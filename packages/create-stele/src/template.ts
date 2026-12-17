import manifest from "../package.json";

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
      routes: "bun run inspect.ts routes",
      openapi: "bun run inspect.ts openapi",
      typecheck: "tsc --noEmit",
    },
    dependencies: {
      "@stele/core": coreDependency ?? manifest.stele.coreRange,
    },
    devDependencies: {
      "@types/bun": "latest",
      typescript: "^5.9.3",
    },
  }, null, 2) + "\n",

  // ── tsconfig.json ─────────────────────────────────────────────────────────
  "tsconfig.json": () => JSON.stringify({
    compilerOptions: {
      target: "ESNext",
      module: "ESNext",
      moduleResolution: "bundler",
      strict: true,
      noImplicitOverride: true,
      resolveJsonModule: true,
      noEmit: true,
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
HOST=127.0.0.1
PORT=4444
METRICS_PORT=0
LOG_LEVEL=info
NODE_ENV=development
`,

  // ── README.md ─────────────────────────────────────────────────────────────
  "README.md": ({ projectName, pkgManager }) => `# ${projectName}

Application Stele pour Bun 1.4.2 ou supérieur.

## Getting started

\`\`\`bash
${pkgManager} run dev
\`\`\`

## Configuration

Copy \`.env.example\` to \`.env\` and adjust values.

## Structure

- main.ts — démarrage et gestion des signaux
- src/Application.ts — modules et configuration
- GET /health/live et GET /health/ready — état de l'application

Exécuter \`bun test\` pour tester l'application sans socket.
Lister les routes avec \`bun run routes\` et exporter le contrat avec \`bun run openapi > openapi.json\`.
`,

  "main.ts": () => `import { Application } from "./src/Application";

export const application = new Application();

process.once("SIGTERM", application.shutdown.bind(application, "SIGTERM"));
process.once("SIGINT", application.shutdown.bind(application, "SIGINT"));

await application.listen();
`,

  "app-base.ts": () => applicationSource(false),
  "app-module.ts": () => applicationSource(true),

  "inspect.ts": () => `import { Application } from "./src/Application";
import manifest from "./package.json";

const catalog = await new Application().inspect();
if (Bun.argv[2] === "routes") {
  console.table(catalog.routes);
} else {
  console.log(JSON.stringify(catalog.openApi({title: manifest.name, version: manifest.version}), null, 2));
}
`,

  "application.test.ts": () => `import { expect, test } from "bun:test";
import { Application } from "./src/Application";

test("application is ready", async () => {
  const app = new Application();
  await app.start();
  try {
    const response = await app.fetch(new Request("http://local/health/ready"));
    expect(response.status).toBe(200);
  } finally {
    await app.stop();
  }
});
`,

  "hello.module.ts": () => `import { Module } from "@stele/core";
import { HelloRoutes } from "./hello.routes";

export class HelloModule extends Module {
  override readonly groups = [HelloRoutes];
}
`,
  "hello.routes.ts": () => `import { RouteGroup, type Router } from "@stele/core";
import { HelloController } from "./hello.controller";

export class HelloRoutes extends RouteGroup {
  override readonly prefix = "/hello";

  register(router: Router): void {
    router.get("/:name?", HelloController, "greet");
  }
}
`,
  "hello.controller.ts": () => `import { Controller, type HttpContext } from "@stele/core";
import { HelloService } from "./hello.service";

export class HelloController extends Controller {
  static readonly inject = [HelloService] as const;

  constructor(private readonly service: HelloService) {
    super();
  }

  greet(context: HttpContext<"/:name?">) {
    return { message: this.service.greet(context.params.name) };
  }
}
`,
  "hello.service.ts": () => `import { Service } from "@stele/core";

export class HelloService extends Service {
  greet(name = "world"): string {
    return "Hello, " + name + "!";
  }
}
`,
};

function applicationSource(module: boolean): string {
  return `import { Application as SteleApplication } from "@stele/core";
${module ? 'import { HelloModule } from "./modules/hello/hello.module";\n' : ""}
export class Application extends SteleApplication {
  override readonly modules = [${module ? "HelloModule" : ""}];

  shutdown(signal: string): void {
    const operation = this.stop();
    void operation.catch((error: unknown) => {
      console.error("Shutdown failed", signal, error);
      process.exitCode = 1;
    });
  }
}
`;
}

export function renderTemplate(name: string, ctx: ProjectTemplate): string {
  const fn = templates[name];
  if (!fn) {
    throw new Error(`Template introuvable: "${name}"`);
  }
  return fn(ctx);
}
