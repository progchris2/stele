export type ProjectTemplate = {
  projectName: string;
  pkgManager: string;
  coreDependency?: string;
};

const templates: Record<string, (ctx: ProjectTemplate) => string> = {
  // ── package.json ──────────────────────────────────────────────────────────
  "package.json": ({ projectName, coreDependency }) => JSON.stringify({
    name: projectName,
    version: "0.0.1",
    private: true,
    type: "module",
    scripts: {
      dev: "bun run --watch main.ts",
      start: "bun run main.ts",
      test: "bun test",
      typecheck: "tsc --noEmit",
    },
    dependencies: {
      "@stele/core": coreDependency ?? "^0.1.0",
    },
    devDependencies: {
      "@types/bun": "latest",
      typescript: "^5.0.0",
    },
  }, null, 2) + "\n",

  // ── tsconfig.json ─────────────────────────────────────────────────────────
  "tsconfig.json": () => JSON.stringify({
    compilerOptions: {
      target: "ESNext",
      module: "ESNext",
      moduleResolution: "bundler",
      strict: true,
      exactOptionalPropertyTypes: true,
      noUncheckedIndexedAccess: true,
      lib: ["ESNext"],
      types: ["bun"],
      baseUrl: ".",
      paths: {
        "@app/*": ["src/*"],
      },
      skipLibCheck: true,
    },
    include: ["**/*.ts"],
    exclude: ["node_modules"],
  }, null, 2) + "\n",

  // ── bunfig.toml ───────────────────────────────────────────────────────────
  "bunfig.toml": () => `[test]
root = "."
`,

  // ── .gitignore ────────────────────────────────────────────────────────────
  "gitignore": () => `node_modules/
.env
dist/
*.log
`,

  // ── .env.example ─────────────────────────────────────────────────────────
  "env.example": () => `# Stele configuration
HOST=0.0.0.0
PORT=4444
METRICS_PORT=0
LOG_LEVEL=info
NODE_ENV=development
`,

  // ── README.md ─────────────────────────────────────────────────────────────
  "README.md": ({ projectName, pkgManager }) => `# ${projectName}

A [Stele](https://github.com/stele-js/stele) application.

## Getting started

\`\`\`bash
${pkgManager} run dev
\`\`\`

## Configuration

Copy \`.env.example\` to \`.env\` and adjust values.

## Structure

\`\`\`
src/
  conf/routes/routes.yml   # Route definitions
  modules/                 # Application modules
main.ts                    # Entry point
\`\`\`
`,

  // ── main.ts (base) ────────────────────────────────────────────────────────
  "main-base.ts": () => `import { HealthModule, Kernel } from "@stele/core";

const health = new HealthModule();
const server = new Kernel({
  routeHandlers: await health.getRouteHandlers(),
});
let stopping: Promise<void> | undefined;

export function shutdown(): Promise<void> {
  stopping ??= server.stop().catch((error: unknown) => {
    stopping = undefined;
    throw error;
  });
  return stopping;
}

function handleSignal(): void {
  void shutdown().catch((error: unknown) => {
    console.error("Failed to stop the server", error);
    process.exitCode = 1;
  });
}

process.once("SIGTERM", handleSignal);
process.once("SIGINT", handleSignal);

await server.start();
`,

  // ── main.ts (module) ─────────────────────────────────────────────────────
  "main-module.ts": () => `import {
  CompositeApplicationModule,
  HealthModule,
  Kernel,
} from "@stele/core";
import { HelloModule } from "@app/modules/hello/hello.module";

const app = new CompositeApplicationModule([
  new HealthModule(),
  new HelloModule(),
]);
const server = new Kernel({
  routeHandlers: await app.getRouteHandlers(),
});
let stopping: Promise<void> | undefined;

export function shutdown(): Promise<void> {
  if (!stopping) {
    stopping = (async () => {
      // A timeout does not settle the underlying resource cleanup.
      if (app.hasPendingCleanup()) {
        throw new Error("Cannot complete shutdown while previous module cleanup is still active");
      }
      const errors: unknown[] = [];
      try {
        await server.stop();
      } catch (error) {
        errors.push(error);
        // Only explicit quiescence permits releasing handler dependencies.
        if (server.hasPendingWork?.() !== false) {
          throw new AggregateError(errors, "Failed to stop the application");
        }
      }
      try {
        await app.stop();
      } catch (error) {
        errors.push(error);
      }
      if (errors.length > 0) {
        throw new AggregateError(errors, "Failed to stop the application");
      }
    })().catch((error: unknown) => {
      stopping = undefined;
      throw error;
    });
  }
  return stopping;
}

function handleSignal(): void {
  void shutdown().catch((error: unknown) => {
    console.error("Failed to stop the application", error);
    process.exitCode = 1;
  });
}

process.once("SIGTERM", handleSignal);
process.once("SIGINT", handleSignal);

await app.start();
try {
  await server.start();
} catch (error) {
  try {
    await app.stop();
  } catch (cleanupError) {
    throw new AggregateError(
      [error, cleanupError],
      "Failed to start the server and stop the application",
      { cause: error },
    );
  }
  throw error;
}
`,

  // ── routes (base) ─────────────────────────────────────────────────────────
  "routes-base.yml": () => `routes:
  - method: GET
    path: /health/live
    handlerKey: health.live

  - method: GET
    path: /health/ready
    handlerKey: health.ready
`,

  // ── routes (module) ───────────────────────────────────────────────────────
  "routes-module.yml": () => `routes:
  - method: GET
    path: /health/live
    handlerKey: health.live

  - method: GET
    path: /health/ready
    handlerKey: health.ready

  - method: GET
    path: /hello/:name
    handlerKey: helloHandler

  - method: GET
    path: /hello
    handlerKey: helloHandler
`,

  // ── hello.module.ts ───────────────────────────────────────────────────────
  "hello.module.ts": () => `import type { ApplicationModule, Handler, LifecycleResource } from "@stele/core";
import { helloHandler } from "./hello.handler";

export class HelloModule implements ApplicationModule {
  readonly name = "hello";

  async getRouteHandlers(): Promise<Record<string, Handler>> {
    return {
      helloHandler,
    };
  }

  getResources(): readonly LifecycleResource[] {
    return [];
  }
}
`,

  // ── hello.handler.ts ──────────────────────────────────────────────────────
  "hello.handler.ts": () => `import type { Handler } from "@stele/core";

export const helloHandler: Handler = (_req, ctx) => {
  const name = ctx.params["name"] ?? "world";
  return Response.json({ message: \`Hello, \${name}!\` });
};
`,
};

export function renderTemplate(name: string, ctx: ProjectTemplate): string {
  const fn = templates[name];
  if (!fn) {
    throw new Error(`Template introuvable: "${name}"`);
  }
  return fn(ctx);
}
