import { existsSync, readdirSync } from "node:fs";
import type { Names, Project, Settings } from "stele-migrations/project";

export const aliases = {
  co: "controller",
  se: "service",
  mo: "module",
  en: "entity",
  re: "repository",
  uc: "use-case",
  po: "port",
  ad: "adapter",
  mi: "middleware",
  gu: "guard",
} as const;
export type Kind = (typeof aliases)[keyof typeof aliases];

// [class suffix, base folder, hexagonal folder, template]
const official: Record<
  Exclude<Kind, "repository">,
  [string, string, string, string]
> = {
  controller: [
    "Controller",
    "controllers",
    "infrastructure/http",
    `import { Controller } from "stele-core";

export class {{name}}Controller extends Controller {
  index() {
    return { component: "{{name}}" };
  }
}
`,
  ],
  service: [
    "Service",
    "services",
    "infrastructure/services",
    `import { Service } from "stele-core";

export class {{name}}Service extends Service {}
`,
  ],
  module: [
    "Module",
    "modules",
    "bootstrap/modules",
    `import { Module } from "stele-core";

export class {{name}}Module extends Module {}
`,
  ],
  entity: [
    "",
    "entities",
    "domain/entities",
    `export class {{name}} {
  constructor(readonly id: string) {}
}
`,
  ],
  "use-case": [
    "",
    "use-cases",
    "application/use-cases",
    `export class {{name}} {
  async execute(): Promise<void> {}
}
`,
  ],
  port: [
    "",
    "ports",
    "domain/ports",
    `export interface {{name}} {
  execute(): Promise<void>;
}
`,
  ],
  adapter: [
    "Adapter",
    "adapters",
    "infrastructure/adapters",
    `export class {{name}}Adapter {
  async execute(): Promise<void> {}
}
`,
  ],
  middleware: [
    "Middleware",
    "middleware",
    "infrastructure/http/middleware",
    `import { Middleware, type HttpContext, type Next } from "stele-core";

export class {{name}}Middleware extends Middleware {
  override handle(_context: HttpContext, next: Next) {
    return next.run();
  }
}
`,
  ],
  guard: [
    "Guard",
    "guards",
    "infrastructure/http/guards",
    `import { Guard, type HttpContext } from "stele-core";

export class {{name}}Guard extends Guard {
  override allows(_context: HttpContext) {
    // Replace this placeholder with the access rule before enabling it.
    return false;
  }
}
`,
  ],
};

const repositories = {
  memory: `export class {{name}}Repository {
  private readonly rows = new Map<string, { id: string }>();

  async findById(id: string) {
    return this.rows.get(id);
  }

  async save(row: { id: string }) {
    this.rows.set(row.id, row);
  }
}
`,
  database: `import { Repository } from "stele-database";
{{databaseImport}}
export class {{name}}Repository extends Repository<{ id: string }> {
{{databaseInject}}  override readonly table = "{{table}}";
}
`,
  orm: `import { EntityRepository } from "stele-orm";
import { {{name}}Entity } from "./entities/{{name}}Entity";
{{databaseImport}}
export class {{name}}Repository extends EntityRepository<{{name}}Entity> {
{{databaseInject}}  override readonly entity = {{name}}Entity;
}
`,
  mongodb: `import { Service } from "stele-core";
import { MongoService } from "stele-mongodb";

export class {{name}}Repository extends Service {
  static readonly inject = [MongoService] as const;

  constructor(private readonly mongo: MongoService) {
    super();
  }

  async findById(id: string) {
    return this.mongo.collection<{ _id: string }>("{{table}}").findOne({ _id: id });
  }
}
`,
};

export const ormEntity = `import { Column, Entity } from "stele-orm";

export class {{name}}Entity extends Entity {
  static readonly table = "{{table}}";
  static readonly columns = { id: Column.string(36).primary() };

  declare id: string;
}
`;

export function isOfficial(kind: string): kind is Kind {
  return kind === "repository" || Object.hasOwn(official, kind);
}

function definition(kind: Kind, settings: Settings) {
  if (kind === "repository")
    return [
      "Repository",
      "repositories",
      "infrastructure/persistence",
      repositories[settings.persistence],
    ] as const;
  return official[kind];
}

function templatePath(project: Project, kind: string) {
  if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(kind))
    throw new Error("Invalid template name " + kind);
  return project.settings.templates + "/" + kind + "/" + kind + ".ts.tpl";
}

export function list(project: Project) {
  const path = project.path(project.settings.templates);
  const local = existsSync(path)
    ? readdirSync(path, { withFileTypes: true })
        .filter(
          (entry) =>
            entry.isDirectory() && /^[a-z][a-z0-9-]*$/.test(entry.name),
        )
        .map((entry) => entry.name)
        .filter((kind) => existsSync(project.path(templatePath(project, kind))))
    : [];
  const lines = Object.entries(aliases).map(
    ([alias, kind]) =>
      alias + "  " + kind + (local.includes(kind) ? " (local override)" : ""),
  );
  return lines
    .concat(
      local
        .filter((kind) => !isOfficial(kind))
        .map((kind) => kind + " (local)"),
    )
    .join("\n");
}

export function add(project: Project, kind: string) {
  if (!isOfficial(kind)) throw new Error("Unknown official template " + kind);
  project.create(
    templatePath(project, kind),
    definition(kind, project.settings)[3],
  );
}

export function render(source: string, variables: Record<string, string>) {
  return source.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_, key: string) => {
    if (!Object.hasOwn(variables, key))
      throw new Error("Unknown template variable " + key);
    return variables[key]!;
  });
}

export function component(project: Project, kind: string, n: Names) {
  const { architecture, persistence } = project.settings;
  const local = project.read(templatePath(project, kind));
  const spec = isOfficial(kind)
    ? definition(kind, project.settings)
    : undefined;
  const source = local ?? spec?.[3];
  if (!source?.trim()) throw new Error("Unknown or empty template " + kind);
  const className = n.name + (spec?.[0] ?? "");
  const folder = spec?.[architecture === "hexagonal" ? 2 : 1] ?? kind + "s";
  const file =
    architecture === "module"
      ? "src/modules/" + n.kebab + "/" + n.kebab + "." + kind + ".ts"
      : "src/" + folder + "/" + className + ".ts";
  const sharedDatabase =
    kind === "repository" &&
    architecture === "hexagonal" &&
    project.read("src/infrastructure/persistence/UserDatabase.ts") !==
      undefined;
  const content = render(source, {
    ...n,
    architecture,
    persistence,
    className,
    databaseImport: sharedDatabase
      ? 'import { UserDatabase } from "./UserDatabase";\n'
      : "",
    databaseInject: sharedDatabase
      ? "  static override readonly inject = [UserDatabase] as const;\n"
      : "",
  });
  return { file, content, className };
}
