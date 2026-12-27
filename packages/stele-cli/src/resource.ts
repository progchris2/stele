import { readFileSync, readdirSync } from "node:fs";
import type { PersistenceDriver } from "stele-migrations/config";
import {
  type Names,
  type Project,
  Source,
  from,
  layout,
  pluralize,
} from "stele-migrations/project";
import {
  databaseDDL,
  databaseDialects,
  fieldVariables,
  internalTable,
  parseFields,
  registerOrmMigrations,
  versionResource,
} from "stele-migrations/resource";
import { render } from "./templates";

type Options = {
  fields?: string;
  schema?: string;
  persistence?: string;
  register?: boolean;
  "dry-run"?: boolean;
  "no-migration"?: boolean;
  "all-dialects"?: boolean;
};
const root = new URL("./resource/", import.meta.url);

export function addResourceTemplates(project: Project) {
  for (const file of readdirSync(root).sort()) {
    if (file.endsWith(".tpl"))
      project.create(
        project.settings.templates + "/resource/" + file,
        readFileSync(new URL(file, root), "utf8"),
      );
  }
}

type Layout = ReturnType<typeof layout>;

function operations(name: string) {
  return [
    {
      key: "create",
      className: "Create" + name,
      args: "id: string, fields: " + name + "Fields",
      body:
        "const item = new " +
        name +
        "(id, fields);\n    await this.repository.insert(item);\n    return item;",
    },
    {
      key: "get",
      className: "Get" + name,
      args: "id: string",
      body: "return this.repository.findById(id);",
    },
    {
      key: "list",
      className: "List" + pluralize(name),
      args: "page: number, perPage: number",
      body: "return this.repository.paginate(page, perPage);",
    },
    {
      key: "update",
      className: "Update" + name,
      args: "id: string, fields: " + name + "Fields",
      body: "return this.repository.replace(id, fields);",
    },
    {
      key: "delete",
      className: "Delete" + name,
      args: "id: string",
      body: "return this.repository.delete(id);",
    },
  ].map((op) => ({
    ...op,
    file: "src/application/use-cases/" + op.className + ".ts",
    method: (label: string) =>
      "  async " + label + "(" + op.args + ") {\n    " + op.body + "\n  }",
  }));
}

function selection(project: Project, only: string | undefined) {
  const { drivers, persistence } = project.settings;
  if (only === undefined)
    return { drivers, defaultDriver: persistence, selector: "driver" };
  const matching = drivers.filter((d) => d === only);
  if (!matching.length && only !== "memory")
    throw new Error("Driver not configured in stele.config.ts: " + only);
  return {
    drivers: matching,
    defaultDriver: only,
    selector: 'driver === "memory" ? "memory" : "' + only + '"',
  };
}

function wiring(
  files: Layout,
  n: Names,
  drivers: readonly PersistenceDriver[],
  hex: boolean,
) {
  const { name, token } = n;
  const imports: string[] = [];
  const cases: string[] = [];
  const useCaseBindings: string[] = [];
  const include = (symbols: string, file: string) =>
    imports.push(
      "import { " +
        symbols +
        ' } from "' +
        (file.startsWith("stele-") ? file : from(files.providers, file)) +
        '";',
    );
  const databaseClass = files.connection.endsWith("/UserDatabase.ts")
    ? "UserDatabase"
    : "ResourceDatabase";
  for (const driver of drivers) {
    const prefix = { database: "Sql", orm: "Orm", mongodb: "Mongo" }[driver];
    const repo = prefix + name + "Repository";
    const dep = {
      database: databaseClass,
      orm: name + "Entities",
      mongodb: "MongoService",
    }[driver];
    include(driver === "orm" ? repo + ", " + dep : repo, files[driver]);
    if (driver === "database") include(dep, files.connection);
    if (driver === "mongodb") include(dep, "stele-mongodb");
    cases.push(`    case "${driver}":
      return bind(${token}_REPOSITORY, ${repo}, [${dep}]).singleton();`);
  }
  if (hex)
    for (const { className, file, key } of operations(name)) {
      include(className, file);
      useCaseBindings.push(
        `    bind(${className}, ${className}, [${token}_REPOSITORY]).${key === "create" ? "request" : "singleton"}(),`,
      );
    }
  return {
    databaseClass,
    providerImports: imports.join("\n"),
    cases: cases.join("\n"),
    useCaseBindings: useCaseBindings.join("\n"),
  };
}

function register(project: Project, n: Names, files: Layout) {
  const { architecture } = project.settings;
  const app = "src/Application.ts";
  const modular = architecture === "module";
  const routes = modular ? files.module : files.routes;
  const symbol = n.name + (modular ? "Module" : "Routes");
  new Source(project, app).classList(
    "Application",
    modular ? "modules" : "groups",
    symbol,
    { [symbol]: from(app, routes) },
  );
  const fn = n.camel + "Providers";
  if (architecture === "hexagonal") {
    const file = "src/bootstrap/providers.ts";
    new Source(project, file).providers(
      "..." + fn + "(config)",
      { [fn]: from(file, files.providers) },
      fn,
    );
  } else {
    new Source(project, app).classList(
      "Application",
      "providers",
      "..." + fn + "(this.providerConfig)",
      { [fn]: from(app, files.providers) },
    );
  }
}

export function generateResource(project: Project, n: Names, options: Options) {
  const { name, kebab } = n;
  const plural = pluralize(kebab);
  const table = plural.replaceAll("-", "_");
  if (
    table.length > 63 ||
    internalTable(table) ||
    [
      "Object",
      "Map",
      "Promise",
      "Response",
      "Request",
      "Date",
      "String",
      "Number",
      "Boolean",
      "Array",
      "Record",
      "Service",
      "DatabaseService",
      "MongoService",
      "EntityRepository",
      "Error",
    ].includes(name)
  )
    throw new Error("Unsupported resource name " + name);
  const fields = parseFields(project, options.fields, options.schema);
  const { architecture } = project.settings;
  const hex = architecture === "hexagonal";
  const { drivers, defaultDriver, selector } = selection(
    project,
    options.persistence,
  );
  const all = !!options["all-dialects"];
  if (all && !drivers.includes("database") && !drivers.includes("orm"))
    throw new Error("--all-dialects requires database or orm persistence");
  const files = layout(project, n);
  const ops = operations(name);
  const classes: Record<string, string> = {
    entity: name,
    port: name + "Repository",
    memory: "InMemory" + name + "Repository",
    database: "Sql" + name + "Repository",
    orm: "Orm" + name + "Repository",
    mongodb: "Mongo" + name + "Repository",
    "orm-entity": name + "Entity",
    controller: name + "Controller",
    input: name + "Input",
    routes: name + "Routes",
    module: name + "Module",
    service: name + "Service",
    connection: "ResourceDatabase",
  };
  const ddl = databaseDDL(fields, table);
  const common = {
    ...n,
    table,
    plural,
    architecture,
    persistence: defaultDriver,
    selector,
    defaultDriver,
    drivers: JSON.stringify(["memory", ...drivers]),
    ddl: JSON.stringify(ddl, null, 2),
    ...fieldVariables(fields),
    ...wiring(files, n, drivers, hex),
  };

  function emit(
    part: string,
    file: string,
    extra: Record<string, string> = {},
    reuse = !!options.register,
  ) {
    const sql = file.endsWith(".sql");
    const filename = part + (sql ? ".sql.tpl" : ".ts.tpl");
    const local = project.settings.templates + "/resource/" + filename;
    const template =
      project.read(local) ?? readFileSync(new URL(filename, root), "utf8");
    if (!template.trim()) throw new Error("Empty template " + local);
    const paths = Object.fromEntries(
      Object.entries(files).map(([key, target]) => [
        key + "Path",
        from(file, target),
      ]),
    );
    const className = extra.className ?? classes[part];
    const content = render(template, {
      ...common,
      ...paths,
      className: className ?? name,
      ...extra,
    });
    if (!content.trim()) throw new Error("Empty output for " + file);
    project.create(file, content, reuse);
    if (options.register && !sql) {
      // Check the staged source, including local overrides, before touching the application.
      const source = new Source(project, file);
      if (className) source.validateExport(className, part);
    }
  }
  emit("entity", files.entity);
  emit("port", files.port);
  emit("memory", files.memory);
  for (const driver of drivers) emit(driver, files[driver]);
  if (
    drivers.some((d) => d !== "mongodb") &&
    files.connection.endsWith("/ResourceDatabase.ts")
  )
    emit("connection", files.connection, {}, true);

  if (drivers.includes("orm")) {
    emit("orm-entity", files.ormEntity);
    if (options.register) {
      if (project.read(files.ormConfig) === undefined)
        emit("orm-config", files.ormConfig);
      new Source(project, files.ormConfig).entity(
        name + "Entity",
        from(files.ormConfig, files.ormEntity),
      );
    }
  }
  if (hex) {
    for (const op of ops) {
      const imported =
        op.key === "create"
          ? name + ", type " + name + "Fields"
          : op.key === "update"
            ? "type " + name + "Fields"
            : "";
      emit("use-case", op.file, {
        className: op.className,
        method: op.method("execute"),
        entityImport: imported
          ? "import { " +
            imported +
            ' } from "' +
            from(op.file, files.entity) +
            '";\n'
          : "",
      });
    }
  } else {
    emit("service", files.service, {
      methods: ops.map((o) => o.method(o.key)).join("\n\n"),
    });
  }
  const inject = hex
    ? ops.map((o) => ({
        symbol: o.className,
        file: o.file,
        param: o.key + "UseCase",
      }))
    : [{ symbol: name + "Service", file: files.service, param: "service" }];
  emit("providers", files.providers);
  emit("input", files.input);
  emit("controller", files.controller, {
    controllerImports: inject
      .map(
        (i) =>
          "import { " +
          i.symbol +
          ' } from "' +
          from(files.controller, i.file) +
          '";',
      )
      .join("\n"),
    injections: inject.map((i) => i.symbol).join(", "),
    parameters: inject
      .map((i) => "    private readonly " + i.param + ": " + i.symbol + ",")
      .join("\n"),
    ...Object.fromEntries(
      ops.map((o) => [
        o.key,
        hex ? o.key + "UseCase.execute" : "service." + o.key,
      ]),
    ),
  });
  emit("routes", files.routes);
  if (architecture === "module") emit("module", files.module);
  const unit = inject[0]!;
  emit("tests", files.tests, {
    unitImport:
      "import { " +
      unit.symbol +
      ' } from "' +
      from(files.tests, unit.file) +
      '";',
    unitCreate:
      "await new " +
      unit.symbol +
      "(repository)." +
      (hex ? "execute" : "create") +
      "(id, fields)",
  });
  if (options.register) register(project, n, files);
  const dryRun = !!options["dry-run"];
  const notes: string[] = [];
  const finish = () => [project.finish(dryRun), ...notes].join("\n");
  if (!options.register || options["no-migration"] || !drivers.length)
    return finish();

  if (drivers.includes("mongodb")) {
    const file = "migrations/mongodb/create_" + table + ".ts";
    const versionFile = versionResource(
      project,
      "mongodb",
      table,
      common.mongoSchema,
    );
    if (versionFile) emit("mongodb-migration", file, { versionFile });
    notes.push(
      "Review the collection validator and MONGODB_URL before running bun run stele migration:up --persistence mongodb",
    );
  }
  if (drivers.includes("orm")) {
    return registerOrmMigrations(
      project,
      files,
      { name: "create_" + table, all, dryRun },
      (manual) => {
        notes.push(
          manual.length
            ? "Manual migration review required\n" +
                manual.join("\n") +
                "\nRun stele migration:review --persistence orm to inspect pending items."
            : "Review the migration files and set DATABASE_URL before running bun run stele migration:up --persistence orm",
        );
        return finish();
      },
    );
  }
  if (drivers.includes("database")) {
    const file = "migrations/create_" + table + ".ts";
    let scripts = false;
    for (const dialect of databaseDialects(all)) {
      if (versionResource(project, dialect, table) === null) continue;
      scripts = true;
      emit("migration", "migrations/" + dialect + "/create_" + table + ".sql", {
        dialect,
        sql: ddl[dialect]!,
      });
    }
    if (scripts) emit("migration", file);
    notes.push(
      "Review the SQL and DATABASE_URL before running bun run stele migration:up --persistence database",
    );
  }
  return finish();
}
