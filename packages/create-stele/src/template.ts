export type ProjectTemplate = {
  projectName: string;
  pkgManager: string;
};

const templates: Record<string, (ctx: ProjectTemplate) => string> = {
  // ── package.json ──────────────────────────────────────────────────────────
  "package.json": ({ projectName, pkgManager }) => JSON.stringify({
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
      "@stele/core": "^0.1.0",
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
      types: ["bun-types"],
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
  "main-base.ts": () => `import { Server } from "@stele/core";

const server = new Server();

process.on("SIGTERM", async () => {
  await server.stop();
});

await server.start();
`,

  // ── main.ts (module) ─────────────────────────────────────────────────────
  "main-module.ts": () => `import { Server, CompositeApplicationModule } from "@stele/core";
import { HelloModule } from "@app/modules/hello/hello.module";

const app = new CompositeApplicationModule([
  new HelloModule(),
]);

await app.start();

const server = new Server({
  routeHandlers: await app.getRouteHandlers(),
});

process.on("SIGTERM", async () => {
  await server.stop();
  await app.stop();
});

await server.start();
`,

  // ── routes (base) ─────────────────────────────────────────────────────────
  "routes-base.yml": () => `routes:
  - method: GET
    path: /health/live
    response:
      status: 200
      json: { status: "ok" }

  - method: GET
    path: /health/ready
    response:
      status: 200
      json: { status: "ok" }
`,

  // ── routes (module) ───────────────────────────────────────────────────────
  "routes-module.yml": () => `routes:
  - method: GET
    path: /health/live
    response:
      status: 200
      json: { status: "ok" }

  - method: GET
    path: /health/ready
    response:
      status: 200
      json: { status: "ok" }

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
