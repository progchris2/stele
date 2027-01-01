import { afterEach, expect, it } from "vitest";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { scaffold, type ScaffoldOptions } from "../src/scaffold";

const root = resolve(import.meta.dirname, "../..");
const projects: string[] = [];
afterEach(() => {
  for (const dir of projects.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

async function project(
  template: ScaffoldOptions["template"] = "base",
  extensions: ScaffoldOptions["extensions"] = [],
) {
  const parent = mkdtempSync(join(tmpdir(), "stele-generate-"));
  projects.push(parent);
  await scaffold(
    {
      projectName: "test",
      template,
      extensions,
      pkgManager: "bun",
      install: false,
      onStep() {},
    },
    { cwd: parent },
  );
  const cwd = join(parent, "test");
  const file = (path: string) => join(cwd, path);
  mkdirSync(file("node_modules"));
  symlinkSync(join(root, "core"), file("node_modules/stele-core"));
  if (extensions.includes("orm"))
    symlinkSync(join(root, "stele-orm"), file("node_modules/stele-orm"));
  symlinkSync(
    join(root, "core/node_modules/typescript"),
    file("node_modules/typescript"),
  );
  const read = (path: string) => readFileSync(file(path), "utf8");
  const write = (path: string, text: string) => writeFileSync(file(path), text);
  function run(args: string[], success = true, input = "") {
    const result = spawnSync("bun", args, {
      cwd,
      env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: parent },
      input,
      encoding: "utf8",
      timeout: 10000,
    });
    expect(result.status, result.stderr + result.stdout).toBe(success ? 0 : 1);
    return success ? result.stdout : result.stderr;
  }
  const cli = (command: string, success = true, input = "") =>
    run(
      [join(root, "core/bin/stele.ts"), ...command.split(" ")],
      success,
      input,
    );
  const routes = () => JSON.parse(run(["inspect.ts", "openapi"])).paths;
  return { file, read, write, run, cli, routes, parent };
}

it.each([
  ["base", "src/controllers/OrderItemController.ts"],
  ["module", "src/modules/order-item/order-item.controller.ts"],
  ["hexagonal", "src/infrastructure/http/OrderItemController.ts"],
  ["twig", "src/controllers/OrderItemController.ts"],
] as const)(
  "places components in %s without registering them implicitly",
  async (template, path) => {
    const { cli, read, file } = await project(template);
    const before = read("src/Application.ts");
    expect(existsSync(file("stele.config.ts"))).toBe(true);
    expect(cli("co order-item --dry-run")).toContain(path);
    expect(existsSync(file(path))).toBe(false);
    cli("generate controller OrderItem");
    expect(read(path)).toContain("class OrderItemController");
    expect(read("src/Application.ts")).toBe(before);
  },
);

it.each(["base", "module", "hexagonal"] as const)(
  "wires routes exactly once for %s and preserves existing routes",
  async (template) => {
    const { cli, read, routes } = await project(template);
    const initial = routes();
    const before = read("src/Application.ts");
    const preview = cli("co Category --register --dry-run");
    expect(preview).toContain("src/Application.ts");
    expect(preview).toContain(
      'router.get("/category", CategoryController, "index")',
    );
    expect(read("src/Application.ts")).toBe(before);
    cli("co Category --register");
    cli("se Category --register");
    const after = read("src/Application.ts");
    cli("co Category --register");
    expect(read("src/Application.ts")).toBe(after);
    expect(routes()).toMatchObject({ ...initial, "/category": { get: {} } });
  },
  15000,
);

it("uses the hexagonal provider factory without changing domain dependencies", async () => {
  const { cli, read, run } = await project("hexagonal");
  cli("uc ListBooks --register");
  cli("po Clock --register");
  cli("ad Clock --register");
  expect(read("src/domain/ports/Clock.ts")).not.toContain("stele-core");
  expect(read("src/application/use-cases/ListBooks.ts")).not.toContain(
    "stele-core",
  );
  const bindings = run([
    "-e",
    'import {Application} from "./src/Application"; console.log(JSON.stringify(new Application().providers.map(p=>[p.key.name,p.scope])))',
  ]);
  expect(JSON.parse(bindings)).toEqual(
    expect.arrayContaining([
      ["ListBooks", "request"],
      ["Clock", "singleton"],
    ]),
  );
}, 10000);

it("supports official overrides and a new local template", async () => {
  const { cli, write, read, file } = await project();
  cli("template add controller");
  const path = ".stele/templates/controller/controller.ts.tpl";
  expect(read(path)).toContain("{{name}}");
  write(
    path,
    "export class {{name}}Controller { readonly label = '{{kebab}}'; }",
  );
  cli("template add controller", false);
  cli("co OrderItem");
  expect(read("src/controllers/OrderItemController.ts")).toContain(
    "'order-item'",
  );
  mkdirSync(file(".stele/templates/event"));
  write(
    ".stele/templates/event/event.ts.tpl",
    "export class {{name}} { readonly key = '{{camel}}'; }",
  );
  expect(cli("template list")).toContain("event");
  cli("generate event user-created");
  expect(read("src/events/UserCreated.ts")).toContain(
    "class UserCreated { readonly key = 'userCreated'",
  );
});

it("refuses ambiguous edits and output collisions before writing anything", async () => {
  const { cli, read, write, file } = await project();
  const app = "src/Application.ts";
  const original = read(app);
  const computed = original.replace("modules = []", "groups = getGroups()");
  write(app, computed);
  expect(cli("co Book --register", false)).toContain("groups");
  expect(read(app)).toBe(computed);
  expect(existsSync(file("src/controllers/BookController.ts"))).toBe(false);
  write(app, original);
  cli("co Book");
  const path = "src/controllers/BookController.ts";
  write(path, "// edited");
  cli("co Book --register", false);
  expect(read(path)).toBe("// edited");
  expect(read(app)).toBe(original);
});

it("rejects unknown kinds, unsafe names, symlinks and invalid configuration", async () => {
  const { cli, file, parent, write } = await project();
  for (const args of [
    "generate ../test Book",
    "co ../Book",
    "co foo.bar",
    "co Book --force",
    "generate unknown Book",
    "en Book --register",
  ])
    cli(args, false);
  symlinkSync(parent, file("src/controllers"));
  cli("co Book", false);
  expect(existsSync(join(parent, "BookController.ts"))).toBe(false);
  write("stele.config.ts", 'export default {architecture:"wrong"}');
  expect(cli("se Test", false)).toContain("architecture");
  write("stele.config.ts", 'export default {templates:"../"}');
  cli("template add controller", false);
  expect(existsSync(join(parent, "controller"))).toBe(false);
});

it.each(["orm", "database", "mongodb"] as const)(
  "selects the %s repository template",
  async (driver) => {
    const { cli, read } = await project("hexagonal", [driver]);
    cli("re Book");
    expect(read("src/infrastructure/persistence/BookRepository.ts")).toContain(
      "stele-" + driver,
    );
  },
);

it("keeps the in-memory HTTP tests isolated after registering a database repository", async () => {
  const { cli, run, file } = await project("hexagonal", ["database"]);
  symlinkSync(
    join(root, "stele-database"),
    file("node_modules/stele-database"),
  );
  cli("re Book --register");
  run(["test", "tests/http.test.ts"]);
  expect(existsSync(file("app.sqlite"))).toBe(false);
  expect(
    run([
      "-e",
      'import {Application} from "./src/Application"; const app=new Application(); await app.start(); console.log(app.providers.map(p=>p.key.name)); await app.stop()',
    ]),
  ).toContain("BookRepository");
});

it("lets modules register a guard and middleware without affecting another module", async () => {
  const { cli, run } = await project("module");
  cli("mo Dashboard --register");
  cli("co Dashboard --register");
  cli("mi Dashboard --register");
  cli("gu Dashboard --register");
  const output = run([
    "-e",
    'import {Application} from "./src/Application"; const catalog=await new Application().inspect(); console.log(JSON.stringify(catalog.routes))',
  ]);
  expect(JSON.parse(output)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        path: "/dashboard",
        guards: ["DashboardGuard"],
        middleware: ["DashboardMiddleware"],
      }),
      expect.objectContaining({
        path: "/hello/:name?",
        guards: [],
        middleware: [],
      }),
    ]),
  );
}, 10000);

it("validates a local override before registering a broken controller", async () => {
  const { cli, read, write, file } = await project();
  const before = read("src/Application.ts");
  write(
    "stele.config.ts",
    'import {defineConfig} from "stele-core/cli"; export default defineConfig({templates:"./custom"})',
  );
  cli("template add controller --dry-run");
  expect(existsSync(file("custom"))).toBe(false);
  cli("template add controller");
  write(
    "custom/controller/controller.ts.tpl",
    "export class {{name}}Controller {}",
  );
  expect(cli("co Broken --register", false)).toContain("index");
  expect(read("src/Application.ts")).toBe(before);
  expect(existsSync(file("src/controllers/BrokenController.ts"))).toBe(false);
  write("custom/controller/controller.ts.tpl", "{{typo}}");
  expect(cli("co Broken", false)).toContain("typo");
});

it("leaves application-defined ports and their bindings alone", async () => {
  const { cli, read, file } = await project("hexagonal");
  const initial = read("src/bootstrap/providers.ts");
  expect(cli("ad UserRepository --register", false)).toContain(
    "UserRepository",
  );
  expect(read("src/bootstrap/providers.ts")).toBe(initial);
  expect(
    existsSync(file("src/infrastructure/adapters/UserRepositoryAdapter.ts")),
  ).toBe(false);
});

it("includes ORM entities in the migration config only on request", async () => {
  const { cli, run, read } = await project("hexagonal", ["orm"]);
  const before = read("stele.config.ts");
  cli("re Book");
  expect(read("stele.config.ts")).toBe(before);
  cli("re Book --register");
  cli("re Book --register");
  const entities = JSON.parse(
    run([
      "-e",
      'import config from "./stele.config"; console.log(JSON.stringify(config.orm.entities.map(e=>e.name)))',
    ]),
  );
  expect(entities.sort()).toEqual(["BookEntity", "UserEntity"]);
});

it("rejects a repository that would reuse a token declared for another type", async () => {
  const { cli, read, file } = await project("hexagonal", ["database"]);
  const before = read("src/bootstrap/providers.ts");
  expect(cli("re User --register", false)).toMatch(
    /UserRepository|USER_REPOSITORY/,
  );
  expect(read("src/bootstrap/providers.ts")).toBe(before);
  expect(
    existsSync(file("src/infrastructure/persistence/UserRepository.ts")),
  ).toBe(false);
});

it("preserves middleware execution order and existing comments", async () => {
  const { cli, read, write, run } = await project();
  cli("co Item --register");
  cli("mi Audit --register");
  const file = "src/Application.ts";
  write(
    file,
    read(file).replace("[AuditMiddleware]", "[/* first */ AuditMiddleware,]"),
  );
  cli("mi Timing --register");
  const order = run([
    "-e",
    'import {Application} from "./src/Application"; console.log(JSON.stringify(new Application().middleware.map(x=>x.name)))',
  ]);
  expect(JSON.parse(order)).toEqual(["AuditMiddleware", "TimingMiddleware"]);
  expect(read(file)).toContain("/* first */ AuditMiddleware");
});

it.each(["base", "module", "hexagonal"] as const)(
  "generates and registers a CRUD resource in %s",
  async (template) => {
    const { cli, read, file, run, routes } = await project(template);
    const flags = "Product --fields name:string,price:number,active:boolean";
    const path =
      template === "hexagonal"
        ? "src/domain/entities/Product.ts"
        : template === "module"
          ? "src/modules/product/product.entity.ts"
          : "src/entities/Product.ts";
    const previous = read("src/Application.ts");
    expect(cli("res " + flags + " --register --dry-run")).toContain(path);
    expect(read("src/Application.ts")).toBe(previous);
    expect(existsSync(file(path))).toBe(false);
    cli("generate resource " + flags);
    expect(routes()["/products"]).toBeUndefined();
    if (template === "hexagonal") {
      for (const source of [
        "src/domain/entities/Product.ts",
        "src/domain/ports/ProductRepository.ts",
        ...[
          "CreateProduct",
          "GetProduct",
          "ListProducts",
          "UpdateProduct",
          "DeleteProduct",
        ].map((name) => "src/application/use-cases/" + name + ".ts"),
      ])
        expect(read(source)).not.toMatch(/stele-|infrastructure|bootstrap/);
    }
    cli("res " + flags + " --register");
    const after = read("src/Application.ts");
    cli("res " + flags + " --register");
    expect(read("src/Application.ts")).toBe(after);
    const paths = routes();
    expect(
      paths["/products"].post.requestBody.content["application/json"].schema
        .properties,
    ).toMatchObject({
      name: { type: "string" },
      price: { type: "number" },
      active: { type: "boolean" },
    });
    expect(
      paths["/products"].get.parameters.map((p: { name: string }) => p.name),
    ).toEqual(["page", "perPage"]);
    expect(Object.keys(paths["/products/{id}"]).sort()).toEqual([
      "delete",
      "get",
      "put",
    ]);
    const output = run([
      "-e",
      `
    import {Application} from "./src/Application";
    const app = new Application();
    await app.start();
    const res=await app.fetch(new Request("http://local/products",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:"Test",price:2.5,active:false})}));
    if(res.status !== 201) throw new Error(await res.text());
    console.log("created "+res.headers.get("location"));
    await app.stop();
  `,
    ]);
    expect(output).toContain("created /products/");
    run(["test", "tests/product.test.ts"]);
  },
  15000,
);

it("uses the resource schema and local CRUD templates without overwriting existing code", async () => {
  const { cli, file, write, read, routes } = await project("hexagonal");
  expect(cli("res User --register", false)).toMatch(/exists/);
  expect(existsSync(file("src/application/use-cases/ListUsers.ts"))).toBe(
    false,
  );
  const template = ".stele/templates/resource/controller.ts.tpl";
  cli("template add resource");
  write(template, "// {{name}} generated here\n" + read(template));
  write(
    "category.json",
    JSON.stringify({ fields: { label: "string", enabled: "boolean" } }),
  );
  cli("res Category --schema category.json --register");
  expect(read("src/infrastructure/http/CategoryController.ts")).toContain(
    "// Category generated here",
  );
  const schema =
    routes()["/categories"].post.requestBody.content["application/json"].schema;
  expect(schema.required).toEqual(["label", "enabled"]);
  const app = read("src/Application.ts");
  cli("res Category --fields broken:string --register", false);
  expect(read("src/Application.ts")).toEqual(app);
});

it("validates a resource definition and every output before writing", async () => {
  const { cli, file, write, read } = await project();
  const app = read("src/Application.ts");
  for (const flags of [
    "--fields id:string",
    "--fields name:bigint",
    "--fields name:number,name:string",
    "--fields constructor:string",
    "--schema ../fields.json",
    "--fields title:string --schema x.json",
    "--persistence orm",
    "--fields title:string --fields price:number",
  ])
    cli("res Product --register " + flags, false);
  mkdirSync(file("tests"));
  write("tests/product.test.ts", "// keep");
  cli("res Product --register", false);
  expect(read("tests/product.test.ts")).toBe("// keep");
  expect(existsSync(file("src/entities/Product.ts"))).toBe(false);
  expect(read("src/Application.ts")).toBe(app);
});

it("uses only the explicitly selected resource adapters and allows a narrower selection", async () => {
  const { cli, read, file } = await project("hexagonal", [
    "database",
    "orm",
    "mongodb",
  ]);
  cli("res Product --register");
  const path = "src/infrastructure/persistence/";
  for (const prefix of ["Sql", "Orm", "Mongo", "InMemory"])
    expect(existsSync(file(path + prefix + "ProductRepository.ts"))).toBe(true);
  expect(read("stele.config.ts")).toContain("ProductEntity");
  cli("res Book --persistence orm --register");
  expect(existsSync(file(path + "OrmBookRepository.ts"))).toBe(true);
  expect(existsSync(file(path + "SqlBookRepository.ts"))).toBe(false);
  expect(existsSync(file(path + "MongoBookRepository.ts"))).toBe(false);
  const implicit = await project("hexagonal", ["orm", "mongodb"]);
  implicit.cli("res Sale");
  expect(existsSync(implicit.file(path + "SqlSaleRepository.ts"))).toBe(false);
  expect(existsSync(file("app.sqlite"))).toBe(false);
});

it("keeps the resource smoke tests offline for MongoDB and respects the application configuration", async () => {
  const { cli, run, file } = await project("module", ["mongodb"]);
  symlinkSync(join(root, "stele-mongodb"), file("node_modules/stele-mongodb"));
  cli("res Book --register");
  run(["test"]);
  const out = run([
    "-e",
    `
    import {Application} from "./src/Application";
    import {ConfigService} from "stele-core";
    const app = new Application({config:new ConfigService({PERSISTENCE_DRIVER:"memory"})});
    await app.start();
    const res = await app.fetch(new Request("http://local/books"));
    console.log("books "+res.status);
    await app.stop();
  `,
  ]);
  expect(out).toContain("books 200");
});

it("recovers explicit resource drivers from older scaffolds", async () => {
  const old = await project("hexagonal", ["database", "orm", "mongodb"]);
  old.write(
    "stele.config.ts",
    'export default {architecture:"hexagonal",persistence:"orm"}',
  );
  const preview = old.cli("res Sale --dry-run");
  expect(preview).toContain("SqlSaleRepository");
  expect(preview).toContain("MongoSaleRepository");
  const modular = await project("module", ["orm", "mongodb"]);
  modular.write(
    "stele.config.ts",
    'export default {architecture:"module",persistence:"orm"}',
  );
  const output = modular.cli("res Sale --dry-run");
  expect(output).toContain("MongoSaleRepository");
  expect(output).not.toContain("SqlSaleRepository");
});

it("plans resource migrations on registration and allows opting out", async () => {
  const { cli, file, read } = await project("base", ["database", "mongodb"]);
  cli("res Product");
  expect(existsSync(file("migrations"))).toBe(false);
  cli("res Product --register --no-migration");
  expect(read("src/Application.ts")).toContain("ProductRoutes");
  expect(existsSync(file("migrations"))).toBe(false);
  const command = "res Product --register";
  const preview = cli(command + " --dry-run");
  expect(preview).toContain("CREATE TABLE");
  expect(preview).toContain("$jsonSchema");
  expect(existsSync(file("migrations"))).toBe(false);
  cli(command);
  expect(read("migrations/sqlite/create_products.sql")).toContain(
    '"name" VARCHAR(255)',
  );
  expect(existsSync(file("migrations/mysql"))).toBe(false);
  expect(existsSync(file("migrations/postgres"))).toBe(false);
  cli(command + " --all-dialects");
  expect(read("migrations/mysql/create_products.sql")).toContain("`products`");
  expect(read("migrations/postgres/create_products.sql")).toContain(
    '"products"',
  );
  expect(cli(command + " --all-dialects")).toContain("No changes");
});

it("generates one ORM migration per dialect from the full registered schema", async () => {
  const { cli, file, read, write, run } = await project("hexagonal", [
    "database",
    "orm",
    "mongodb",
  ]);
  write(".env", "DATABASE_URL=postgresql://localhost/unused\n");
  const before = read("stele.config.ts");
  expect(existsSync(file("stele-orm.config.ts"))).toBe(false);
  expect(before).toContain("defineConfig(");
  const flags =
    "res Product --fields name:string,price:number,active:boolean --register";
  const version = "000002_create_products";
  const preview = cli(flags + " --dry-run");
  expect(preview).toContain("migrations/postgres/" + version + "/up.sql");
  expect(preview).toContain('CREATE TABLE "products"');
  expect(preview).not.toContain("migrations/sqlite/");
  expect(read("stele.config.ts")).toBe(before);
  expect(existsSync(file("migrations/postgres/" + version))).toBe(false);
  cli(flags);
  expect(existsSync(file("migrations/sqlite/" + version))).toBe(false);
  expect(existsSync(file("migrations/create_products.ts"))).toBe(false);
  expect(read("migrations/mongodb/create_products.ts")).toContain(
    "$jsonSchema",
  );
  cli(flags + " --all-dialects");
  for (const dialect of ["sqlite", "mysql", "postgres"]) {
    const dir = "migrations/" + dialect + "/" + version;
    const schema = JSON.parse(read(dir + "/schema.json"));
    expect(schema.dialect).toBe(dialect);
    expect(schema.tables.map((t: { name: string }) => t.name)).toEqual([
      "products",
      "users",
    ]);
    expect(read(dir + "/up.sql")).not.toContain("users");
    expect(read(dir + "/down.sql")).toContain("DROP TABLE");
  }
  expect(cli(flags + " --all-dialects")).toContain("No changes");
  expect(readdirSync(file("migrations/sqlite")).sort()).toEqual([
    "000001_users",
    version,
  ]);
  expect(existsSync(file("app.sqlite"))).toBe(false);
  write(".env", "DATABASE_URL=sqlite://./app.sqlite\n");
  const orm = join(root, "stele-orm/bin/stele-orm.ts");
  expect(run([orm, "migration:generate", "unchanged"])).toContain("No changes");
  run([orm, "migration:up"]);
  expect(run([orm, "migration:status"])).toContain(version);
  run([orm, "migration:down", "--yes"]);
  expect(run([orm, "migration:status"])).toContain("pending");
}, 15000);

it("uses the configured ORM directory, dialect and local resource entity template", async () => {
  const { cli, read, write, file } = await project("module", ["orm"]);
  write(
    "stele.config.ts",
    'export default {architecture:"module", persistence:"orm", drivers:["orm"]}',
  );
  write(
    "stele-orm.config.ts",
    'export default {entities: [], dialect: "mysql", directory: "./db/versions"};',
  );
  cli("template add resource");
  const template = ".stele/templates/resource/orm-entity.ts.tpl";
  write(
    template,
    read(template).replace(
      "{{columns}}",
      "{{columns}}\n    note: Column.string(50),",
    ),
  );
  cli("res Product --register --no-migration");
  expect(read("stele-orm.config.ts")).toContain("ProductEntity");
  expect(existsSync(file("db"))).toBe(false);
  cli("res Product --register");
  expect(read("db/versions/mysql/000001_create_products/up.sql")).toContain(
    "`note` VARCHAR(50)",
  );
  expect(existsSync(file("migrations"))).toBe(false);
});

it("initializes ORM history and reports pending changes without overwriting prior versions", async () => {
  const { cli, file, read, write } = await project("base", ["orm"]);
  const original = "migrations/sqlite/000001_create_users/";
  expect(cli("generate resource User --register --dry-run")).toContain(
    original + "up.sql",
  );
  expect(existsSync(file("migrations"))).toBe(false);
  expect(existsSync(file("stele-orm.config.ts"))).toBe(false);
  cli("generate resource User --register");
  const initial = read(original + "schema.json");
  const entity = "src/repositories/entities/UserEntity.ts";
  write(entity, read(entity).replace("Column.string()", "Column.string(30)"));
  const result = cli("res Book --register");
  expect(result).toContain("Manual migration review required");
  expect(result).toContain("users.name");
  expect(read(original + "schema.json")).toBe(initial);
  expect(
    existsSync(
      file("migrations/sqlite/000002_create_books/schema.pending.json"),
    ),
  ).toBe(true);
  expect(cli("res Article --register", false)).toContain("pending");
  expect(read("stele.config.ts")).not.toContain("Article");
});

it("uses the project's SQL template and refuses to replace reviewed scripts", async () => {
  const { cli, file, read, write } = await project("base", ["database"]);
  write(".env", "DATABASE_URL=mysql://localhost/unused\n");
  cli("template add resource");
  write(
    ".stele/templates/resource/migration.sql.tpl",
    "-- {{dialect}}\n{{sql}}\n",
  );
  cli("res Product --register");
  const script = "migrations/mysql/create_products.sql";
  expect(read(script)).toContain(
    "-- mysql\nCREATE TABLE IF NOT EXISTS `products`",
  );
  expect(existsSync(file("migrations/sqlite"))).toBe(false);
  write(script, "-- reviewed");
  expect(cli("res Product --register --all-dialects", false)).toContain(script);
  expect(read(script)).toBe("-- reviewed");
  expect(existsSync(file("migrations/sqlite"))).toBe(false);
});

it("rolls back the resource plan on a pending version or an unsafe migration path", async () => {
  const { cli, file, read, write } = await project("hexagonal", [
    "orm",
    "mongodb",
  ]);
  const original = read("stele.config.ts");
  const app = read("src/Application.ts");
  write("migrations/mysql/000001_users/schema.pending.json", "{}");
  expect(cli("res Book --register --all-dialects", false)).toContain("pending");
  expect(read("stele.config.ts")).toBe(original);
  expect(read("src/Application.ts")).toBe(app);
  expect(existsSync(file("src/domain/entities/Book.ts"))).toBe(false);
  expect(existsSync(file("migrations/mongodb"))).toBe(false);
  expect(readdirSync(file("migrations/sqlite"))).toEqual(["000001_users"]);
  write("stele.config.ts", original.replace("./migrations", "../outside"));
  expect(cli("res Book --register", false)).toContain("Invalid project path");
  expect(existsSync(file("src/domain/entities/Book.ts"))).toBe(false);
});

it("derives MongoDB validation from a resource schema and respects persistence overrides", async () => {
  const { cli, file, read, write } = await project("module", [
    "orm",
    "mongodb",
  ]);
  write(
    "product.json",
    JSON.stringify({
      fields: { label: "string", amount: "number", active: "boolean" },
    }),
  );
  cli("res Product --register --persistence mongodb --schema product.json");
  const script = read("migrations/mongodb/create_products.ts");
  expect(script).toContain("createCollection");
  const plan = read("migrations/mongodb/versions/000001_create_products.json");
  for (const text of [
    "dropCollection",
    "$jsonSchema",
    "additionalProperties",
    "_id",
    "amount",
    "label",
    "active",
    "bool",
    "double",
    "maxLength",
  ])
    expect(plan).toContain(text);
  expect(readdirSync(file("migrations"))).toEqual(["mongodb"]);
  cli("res Book --register --persistence memory");
  expect(readdirSync(file("migrations/mongodb")).sort()).toEqual([
    "create_products.ts",
    "versions",
  ]);
  for (const command of [
    "co Note --no-migration",
    "res Note --all-dialects",
    "res Note --register --all-dialects --no-migration",
    "res Note --register --persistence mongodb --all-dialects",
  ])
    cli(command, false);
  expect(existsSync(file("src/modules/note"))).toBe(false);
});

it("applies a standalone database resource migration only on explicit request", async () => {
  const { cli, run, file } = await project("base", ["database"]);
  symlinkSync(
    join(root, "stele-database"),
    file("node_modules/stele-database"),
  );
  cli(
    "res Article --fields title:string,published:boolean,price:number --register",
  );
  expect(existsSync(file("app.sqlite"))).toBe(false);
  run(["run", "migrations/create_articles.ts"]);
  expect(existsSync(file("app.sqlite"))).toBe(true);
  run([
    "-e",
    `
    import {Application} from "./src/Application";
    const app = new Application();
    await app.start();
    const response = await app.fetch(new Request("http://local/articles",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({title:"News",published:false,price:0.75})}));
    if (response.status !== 201) throw new Error(await response.text());
    const all = await app.fetch(new Request("http://local/articles"));
    const {data} = await all.json();
    if(data.length!==1 || data[0].published!==false || data[0].price!==0.75) throw new Error("SQL round trip");
    await app.stop();
  `,
  ]);
});

it("tracks ordered SQL versions, previews without writes and protects nonempty tables", async () => {
  const { cli, file, run } = await project("base", ["database"]);
  cli("res Product --register");
  cli("res Article --register");
  const status = cli("migration:status");
  expect(status).toContain("pending  000001_create_products");
  expect(status).toContain("pending  000002_create_articles");
  expect(cli("migration:up --steps 1 --dry-run")).toContain(
    "000001_create_products",
  );
  expect(existsSync(file("app.sqlite"))).toBe(false);
  expect(cli("migration:up --steps 1")).toContain(
    "Applied 000001_create_products",
  );
  expect(cli("migration:status")).toContain("pending  000002_create_articles");
  cli("migration:up");
  expect(cli("migration:up")).toContain("Already up to date");
  run([
    "-e",
    `import {Database} from "bun:sqlite"; new Database("app.sqlite").run("INSERT INTO products VALUES ('one','one')")`,
  ]);
  expect(cli("migration:down --steps 2 --yes", false)).toContain(
    "--allow-data-loss",
  );
  expect(cli("migration:status")).toContain("applied  000002_create_articles");
  cli("migration:down --yes");
  expect(cli("migration:down --dry-run")).toContain("000001_create_products");
  expect(cli("migration:down --allow-data-loss", false)).toContain("--yes");
  cli("migration:down --yes --allow-data-loss");
  expect(cli("migration:status")).toContain("pending  000001_create_products");
  cli("migration:up");
}, 20000);

it("refuses modified and interrupted SQL migration history", async () => {
  const { cli, run, write, read } = await project("module", ["database"]);
  cli("res Book --register");
  cli("migration:up");
  const path = "migrations/sqlite/create_books.sql";
  const sql = read(path);
  write(path, sql + "\n-- changed");
  for (const command of [
    "migration:status",
    "migration:up",
    "migration:down --yes --allow-data-loss",
  ])
    expect(cli(command, false)).toContain("Modified migration");
  write(path, sql);
  run([
    "-e",
    `import {Database} from "bun:sqlite"; new Database("app.sqlite").run("UPDATE stele_resource_migrations SET state='applying'")`,
  ]);
  expect(cli("migration:status", false)).toContain("Interrupted");
});

it("refuses a replaced table or deleted migration even when data loss is allowed", async () => {
  const { cli, run, file } = await project("base", ["database"]);
  cli("res Category --register");
  cli("migration:up");
  run([
    "-e",
    `import {Database} from "bun:sqlite"; new Database("app.sqlite").run("DROP TABLE categories; CREATE TABLE categories(id VARCHAR(36) NOT NULL PRIMARY KEY, name VARCHAR(255) NOT NULL)")`,
  ]);
  expect(cli("migration:down --yes --allow-data-loss", false)).toContain(
    "replaced",
  );
  rmSync(file("migrations/sqlite/create_categories.sql"));
  expect(cli("migration:status", false)).toContain("Missing migration file");
});

it("checks standalone SQL before changes and reports missing migrations on a memory project", async () => {
  const { cli, file, write } = await project("base", ["database"]);
  cli("res Product --register");
  write(
    "migrations/sqlite/create_products.sql",
    "CREATE TABLE other (id TEXT);",
  );
  expect(cli("migration:up --dry-run", false)).toContain(
    "Expected one CREATE TABLE for products",
  );
  expect(existsSync(file("app.sqlite"))).toBe(false);
  const memory = await project();
  for (const command of [
    "migration:status --all",
    "migration:up",
    "migration:down --yes",
  ])
    expect(memory.cli(command)).toContain("No migrations");
});

it("never owns a table created outside the SQL runner, even with --allow-data-loss", async () => {
  const { cli, run, write, file } = await project("base", ["database"]);
  mkdirSync(file("migrations/sqlite"), { recursive: true });
  write(
    "migrations/sqlite/create_books.sql",
    "CREATE TABLE IF NOT EXISTS books (id INTEGER PRIMARY KEY);",
  );
  run([
    "-e",
    `import {Database} from "bun:sqlite"; new Database("app.sqlite").run("CREATE TABLE books (id INTEGER PRIMARY KEY)")`,
  ]);
  expect(cli("migration:status")).toContain("external");
  expect(cli("migration:up")).toContain("external");
  cli("migration:down --yes --allow-data-loss");
  expect(cli("migration:status")).toContain("external");
  write(
    "migrations/sqlite/create_notes.sql",
    "CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY);",
  );
  expect(cli("migration:up")).toContain("create_notes");
  expect(cli("migration:down --yes")).toContain("create_notes");
});

it("passes inline settings to ORM binaries expecting a standalone config", async () => {
  const { cli, file, write } = await project();
  write(
    "stele.config.ts",
    `class Item {
      static table = "items";
      static columns = {};
      static metadata() {}
    }
    export default { orm: { entities: [Item], dialect: "sqlite", directory: "./custom/sql" } };`,
  );
  // The 0.1.0 binary resolves directory relative to --config and only reads
  // the default export. Keep this contract covered after the npm release changes.
  const orm = "node_modules/stele-orm";
  mkdirSync(file(orm + "/src"), { recursive: true });
  write(
    orm + "/package.json",
    JSON.stringify({ main: "./src/index.ts", bin: { "stele-orm": "cli.ts" } }),
  );
  write(orm + "/src/index.ts", "");
  write(
    orm + "/cli.ts",
    `import { dirname, resolve } from "node:path";
    const path = resolve(process.argv[process.argv.indexOf("--config") + 1]);
    const config = (await import(path)).default;
    if (resolve(dirname(path), config.directory) !== resolve("custom/sql"))
      throw new Error("Wrong migration directory");
    console.log(config.dialect, config.entities[0].table);`,
  );
  expect(cli("migration:status")).toContain("sqlite items");
  expect(existsSync(file("stele-orm.config.ts"))).toBe(false);
});

it("shares migration history with the installed ORM and checks its rollback targets", async () => {
  const { cli, file, run, write } = await project("hexagonal", [
    "orm",
    "database",
  ]);
  write(
    ".env",
    "DATABASE_URL=sqlite://./app.sqlite\nPERSISTENCE_DRIVER=database\n",
  );
  cli("res Product --register");
  expect(cli("migration:up --dry-run")).toContain("000002_create_products");
  expect(existsSync(file("app.sqlite"))).toBe(false);
  const orm = join(root, "stele-orm/bin/stele-orm.ts");
  run([orm, "migration:up", "--steps", "1"]);
  expect(
    cli("migration:status --all").match(/000002_create_products/g),
  ).toHaveLength(1);
  cli("migration:up --persistence orm");
  expect(run([orm, "migration:status"])).toContain(
    "applied  000002_create_products",
  );
  run([
    "-e",
    `import {Database} from "bun:sqlite"; new Database("app.sqlite").run("INSERT INTO products VALUES ('one','one')")`,
  ]);
  expect(cli("migration:down --yes", false)).toContain("--allow-data-loss");
  cli("migration:down --yes --allow-data-loss");
  expect(run([orm, "migration:status"])).toContain(
    "pending  000002_create_products",
  );
}, 15000);

it("validates migration options and resolves the configured targets before writing", async () => {
  const { cli, file, write } = await project("base", ["database", "mongodb"]);
  cli("res Note --register");
  write(".env", "PERSISTENCE_DRIVER=memory\n");
  expect(cli("migration:status")).toContain("memory");
  expect(cli("migration:status --persistence database")).toContain(
    "create_notes",
  );
  expect(cli("migration:up --all", false)).toContain("MONGODB_URL");
  for (const command of [
    "migration:down --yes --all",
    "migration:up --all --persistence database",
    "migration:up --steps 0",
    "migration:up --steps 2 --steps 2",
    "migration:status --steps 2",
    "migration:down",
    "migration:status --yes",
    "migration:status --persistence orm",
    "migration:up --allow-data-loss",
    "migration:up --register",
    "migration:status ignored",
    "co Book --all",
  ])
    cli(command, false);
  expect(existsSync(file("app.sqlite"))).toBe(false);
});

it("generates offline ORM changes with inferred names, explicit names and review steps", async () => {
  const { cli, read, file, write } = await project("hexagonal", ["orm"]);
  cli("res Product --register --all-dialects");
  expect(cli("migration:generate --all-dialects")).toContain("No changes");
  const entity = "src/infrastructure/persistence/entities/ProductEntity.ts";
  write(
    entity,
    read(entity).replace(
      "name: Column.string(),",
      "name: Column.string(),\n    stock: Column.integer().nullable(),",
    ),
  );
  const preview = cli("migration:generate --all-dialects --dry-run");
  expect(preview).toContain("000003_update_products");
  expect(preview).toContain("ADD COLUMN");
  expect(readdirSync(file("migrations/sqlite"))).toHaveLength(2);
  cli("migration:generate add_stock --all-dialects");
  for (const dialect of ["sqlite", "postgres", "mysql"]) {
    const dir = "migrations/" + dialect + "/000003_add_stock/";
    expect(read(dir + "up.sql")).toContain("stock");
    expect(read(dir + "down.sql")).toContain("DROP COLUMN");
  }
  expect(cli("migration:generate")).toContain("No changes");
  write(entity, read(entity).replace("Column.string(),", "Column.string(50),"));
  expect(cli("migration:generate")).toContain(
    "Manual migration review required",
  );
  expect(
    existsSync(
      file("migrations/sqlite/000004_update_products/schema.pending.json"),
    ),
  ).toBe(true);
  expect(existsSync(file("app.sqlite"))).toBe(false);
}, 15000);

it.each([
  ["base", "src/entities/Product.ts"],
  ["module", "src/modules/product/product.entity.ts"],
  ["hexagonal", "src/domain/entities/Product.ts"],
] as const)(
  "evolves registered %s resource fields offline and reverses the SQL on SQLite",
  async (arch, path) => {
    const { cli, read, write, file, run } = await project(arch, [
      "database",
      "mongodb",
    ]);
    cli("res Product --register --all-dialects");
    expect(cli("migration:generate --all")).toContain("No changes");
    const add = (field: string) =>
      write(
        path,
        read(path).replace("name: string;", "name: string;\n  " + field),
      );
    add("stock?: number;");
    const preview = cli("migration:generate --all --all-dialects --dry-run");
    expect(preview).toContain("ADD COLUMN");
    expect(preview).toContain("mongodb/versions/000002_update_products");
    expect(readdirSync(file("migrations/sqlite/versions"))).toHaveLength(1);
    cli("migration:generate --all --all-dialects");
    const version = "/versions/000002_update_products.json";
    for (const driver of ["mysql", "sqlite", "postgres"]) {
      const script = JSON.parse(read("migrations/" + driver + version));
      expect(script.up.sql[0]).toContain("ADD COLUMN");
      expect(script.down.sql[0]).toContain("DROP COLUMN");
    }
    const mongo = JSON.parse(read("migrations/mongodb" + version));
    expect(mongo.up.validator.$jsonSchema.properties.stock).toBeDefined();
    expect(mongo.down.validator.$jsonSchema.properties.stock).toBeUndefined();
    expect(cli("migration:generate --all --all-dialects")).toContain(
      "No changes",
    );
    expect(existsSync(file("app.sqlite"))).toBe(false);
    cli("migration:up --persistence database");
    const columns = () =>
      run([
        "-e",
        `import {Database} from "bun:sqlite";console.log(JSON.stringify(new Database("app.sqlite").query("PRAGMA table_info(products)").all()))`,
      ]);
    expect(columns()).toContain("stock");
    cli("migration:down --yes --persistence database");
    expect(columns()).not.toContain("stock");
    cli("migration:up --persistence database");
    add("description: string | null;");
    cli("migration:generate describe --persistence database");
    cli("migration:up --persistence database");
    expect(columns()).toContain("description");
    expect(cli("migration:status --persistence database")).toContain(
      "applied  000003_describe",
    );
  },
  20000,
);

it("blocks risky changes until reviewed and preserves the previous versions", async () => {
  const { cli, read, write, file } = await project("base", [
    "database",
    "mongodb",
  ]);
  cli("res Product --register");
  const first = read("migrations/sqlite/versions/000001_create_products.json");
  const path = "src/entities/Product.ts";
  write(path, read(path).replace("name: string;", "title: string;"));
  expect(cli("migration:generate rename_product --all")).toContain(
    "Manual migration review required",
  );
  expect(cli("migration:status --persistence database")).toContain(
    "review  000002_rename_product",
  );
  expect(cli("migration:up --persistence database", false)).toContain("review");
  expect(cli("migration:generate --all", false)).toContain("pending");
  expect(read("migrations/sqlite/versions/000001_create_products.json")).toBe(
    first,
  );
  const version = "migrations/sqlite/versions/000002_rename_product.json";
  const plan = JSON.parse(read(version));
  expect(plan.review.join(" ")).toContain("name");
  expect(plan.review.join(" ")).toContain("title");
  plan.up.sql = ['ALTER TABLE "products" RENAME COLUMN "name" TO "title";'];
  plan.down.sql = ['ALTER TABLE "products" RENAME COLUMN "title" TO "name";'];
  plan.review = [];
  write(version, JSON.stringify(plan));
  cli("migration:up --persistence database");
  expect(cli("migration:generate --persistence database")).toContain(
    "No changes",
  );
  expect(readdirSync(file("migrations/mongodb/versions"))).toHaveLength(2);
});

it("maps handwritten entities explicitly and never executes their source", async () => {
  const { cli, write, read, file } = await project("base", [
    "database",
    "mongodb",
  ]);
  write(
    "stele.config.ts",
    `export default {drivers:["database","mongodb"], mappings:[
    { source:"src/Inventory.ts", entity:"Stock", table:"stocks", drivers:["database","mongodb"], columns:{quantity:"stock_count"} }
  ]}`,
  );
  write(
    "src/Inventory.ts",
    'throw new Error("do not import"); export class Stock {constructor(readonly id:string, readonly quantity:number){} }',
  );
  cli("migration:generate init --all");
  expect(read("migrations/sqlite/versions/000001_init.json")).toContain(
    "stock_count",
  );
  expect(cli("migration:generate --all")).toContain("No changes");
  write(
    "src/Inventory.ts",
    "export interface Stock { id: string; quantity:number; enabled?: boolean }",
  );
  cli("migration:generate --all");
  expect(
    read("migrations/mongodb/versions/000002_update_stocks.json"),
  ).toContain("enabled");
  cli("migration:up");
  expect(existsSync(file("app.sqlite"))).toBe(true);
});

it("shares ORM changes, skips unregistered resources and honors pinned drivers", async () => {
  const { cli, read, write, file } = await project("module", [
    "orm",
    "database",
    "mongodb",
  ]);
  cli("res Book --register");
  cli("res Draft");
  cli("res Sale --register --no-migration --persistence database");
  cli("migration:generate --all");
  expect(readdirSync(file("migrations/sqlite/versions"))).toEqual([
    "000001_create_sales.json",
  ]);
  const path = "src/modules/book/book.entity.ts";
  write(
    path,
    read(path).replace("name: string;", "name: string; active?:boolean;"),
  );
  expect(cli("migration:generate --persistence orm")).toContain("No changes");
  expect(cli("migration:generate --persistence mongodb")).toContain(
    "update_books",
  );
  expect(cli("migration:generate --all")).toContain("No changes");
  for (const command of [
    "migration:generate ../bad",
    "migration:generate a b",
    "migration:generate --steps 2",
    "migration:generate --yes",
    "migration:generate --persistence mongodb --all-dialects",
    "migration:generate --all --persistence orm",
    "migration:status --all-dialects",
  ])
    cli(command, false);
}, 15000);

it("distinguishes optional and nullable MongoDB fields and reviews risky SQL together", async () => {
  const { cli, read, write, file } = await project("base", [
    "database",
    "mongodb",
  ]);
  cli("res OrderItem --register --no-migration");
  cli("migration:generate --all");
  cli("res OrderItem --register");
  expect(existsSync(file("migrations/sqlite/create_order_items.sql"))).toBe(
    false,
  );
  const source = "src/entities/OrderItem.ts";
  write(
    source,
    read(source).replace(
      "name: string;",
      "name: number; enabled: boolean; price?: number | null; note: string | null;",
    ),
  );
  const output = cli("migration:generate --all");
  expect(output).toContain("Manual migration review required");
  const version = "/versions/000002_update_order_items.json";
  const sql = JSON.parse(read("migrations/sqlite" + version));
  expect(sql.review).toHaveLength(2);
  expect(sql.up.sql[0]).toContain("note");
  const mongo = JSON.parse(read("migrations/mongodb" + version));
  expect(mongo.review).toHaveLength(3);
  expect(mongo.up.validator.$jsonSchema.required).toEqual([
    "_id",
    "enabled",
    "name",
    "note",
  ]);
  expect(mongo.up.validator.$jsonSchema.properties.price.bsonType).toContain(
    "null",
  );
  expect(cli("migration:up --dry-run", false)).toContain("review");
  expect(existsSync(file("app.sqlite"))).toBe(false);
}, 15000);

it("rejects incomplete or misdirected inverses and never alters external tables", async () => {
  const { cli, read, write, run } = await project("base", ["database"]);
  cli("res Product --register");
  const source = "src/entities/Product.ts";
  write(
    source,
    read(source).replace("name: string;", "name: string; enabled?: boolean;"),
  );
  cli("migration:generate");
  const file = "migrations/sqlite/versions/000002_update_products.json";
  const plan = read(file);
  const invalid = JSON.parse(plan);
  invalid.down.sql = ['ALTER TABLE "others" DROP COLUMN "enabled";'];
  write(file, JSON.stringify(invalid));
  expect(cli("migration:up", false)).toContain("Review down.sql");
  write(file, plan);
  run([
    "-e",
    'import {Database} from "bun:sqlite";new Database("app.sqlite").run("CREATE TABLE products (id TEXT)")',
  ]);
  expect(cli("migration:up", false)).toContain("external");
  expect(cli("migration:status")).toContain("review  000002");
});

it("stages all targets before writing and validates the mapped entity declaration", async () => {
  const { cli, file, write } = await project("base", ["database", "mongodb"]);
  const mappings = [
    {
      source: "src/Stock.ts",
      entity: "Stock",
      table: "stocks",
      drivers: ["database"],
    },
    {
      source: "src/Item.ts",
      entity: "Item",
      table: "items",
      drivers: ["mongodb"],
    },
  ];
  const config = () =>
    write(
      "stele.config.ts",
      "export default " +
        JSON.stringify({ drivers: ["database", "mongodb"], mappings }),
    );
  config();
  write("src/Stock.ts", "export interface Stock {name:string}");
  write("src/Item.ts", "export interface Item { name: string[] }");
  expect(cli("migration:generate --all", false)).toContain("Item.name");
  expect(existsSync(file("migrations/sqlite"))).toBe(false);
  mappings.push(mappings[0]!);
  config();
  expect(cli("migration:generate --all", false)).toContain("duplicate");
});

it("evolves explicitly mapped hexagonal users without changing the original SQL script", async () => {
  const { cli, read, write } = await project("hexagonal", ["database"]);
  write(
    "stele.config.ts",
    'export default {architecture:"hexagonal",drivers:["database"],mappings:[{source:"src/domain/entities/User.ts",entity:"User",table:"users",drivers:["database"]}]}',
  );
  const sql = read("migrations/001_users.sql");
  expect(cli("migration:generate")).toContain("No changes");
  const file = "src/domain/entities/User.ts";
  write(
    file,
    read(file).replace(
      "readonly username: string;",
      "readonly username: string; readonly email?: string;",
    ),
  );
  expect(cli("migration:generate")).toContain("000001_update_users");
  cli("migration:up");
  cli("migration:down --yes");
  expect(read("migrations/001_users.sql")).toBe(sql);
});

it("reviews SQL changes by stable number with a final offline approval and immutable applied versions", async () => {
  const { cli, read, write, file } = await project("base", ["database"]);
  cli("res Product --register");
  const src = "src/entities/Product.ts";
  write(src, read(src).replace("name: string;", "title: string;"));
  cli("migration:generate rename");
  const command = "migration:review 000002_rename";
  const fileName = "migrations/sqlite/versions/000002_rename.json";
  const before = read(fileName);
  expect(cli("migration:review")).toContain("000002_rename");
  expect(cli(command)).toContain("title");
  expect(cli(command + " --approve", false)).toContain("up.sql");
  expect(read(fileName)).toBe(before);
  const plan = JSON.parse(before);
  plan.up.sql = ['ALTER TABLE "products" RENAME COLUMN "name" TO "title";'];
  plan.down.sql = plan.up.sql;
  write(fileName, JSON.stringify(plan));
  expect(cli(command + " --approve", false)).toContain("down.sql");
  plan.down.sql = ['ALTER TABLE "products" RENAME COLUMN "title" TO "name";'];
  write(fileName, JSON.stringify(plan));
  expect(cli(command + " --approve --dry-run")).toContain("Dry run");
  expect(read(fileName)).toBe(JSON.stringify(plan));
  cli(command + " --approve --item 1");
  expect(JSON.parse(read(fileName)).review).toEqual([plan.review[1]]);
  expect(cli(command + " --approve --item 1", false)).toContain("item");
  expect(cli("migration:up --dry-run", false)).toContain("review");
  expect(cli("migration:generate", false)).toContain("pending");
  cli(command + " --approve --item 2");
  expect(JSON.parse(read(fileName)).review).toEqual([]);
  expect(existsSync(file("app.sqlite"))).toBe(false);
  expect(cli("migration:review")).toContain("No migrations to review");
  cli("migration:up");
  const approved = read(fileName);
  cli(command + " --approve", false);
  expect(read(fileName)).toBe(approved);
  cli("migration:down --yes");
  expect(cli("migration:generate")).toContain("No changes");
}, 20000);

it("reviews MongoDB interactively, checks both validators offline and invalidates stale approvals", async () => {
  const { cli, read, write } = await project("module", ["mongodb"]);
  cli("res Book --register");
  const src = "src/modules/book/book.entity.ts";
  write(
    src,
    read(src).replace("name: string;", "name: number; title: string;"),
  );
  cli("migration:generate adjust");
  const command = "migration:review 000002_adjust";
  const path = "migrations/mongodb/versions/000002_adjust.json";
  const before = read(path);
  cli(command + " --interactive", true, "\n");
  expect(read(path)).toBe(before);
  for (const direction of ["up", "down"]) {
    const invalid = JSON.parse(before);
    invalid[direction].validator.$jsonSchema.required = [];
    write(path, JSON.stringify(invalid));
    expect(cli(command + " --approve", false)).toContain("validator");
  }
  write(path, before);
  cli(command + " --interactive", true, "1\n");
  const partial = JSON.parse(read(path));
  expect(partial.review).toHaveLength(1);
  partial.schema.push({ key: "available", type: "boolean", optional: true });
  partial.up.validator.$jsonSchema.properties.available = { bsonType: "bool" };
  write(path, JSON.stringify(partial));
  cli(command + " --approve --item 2");
  expect(JSON.parse(read(path)).review).toHaveLength(1);
  cli(command + " --interactive", true, "all\n");
  expect(JSON.parse(read(path)).review).toEqual([]);
}, 15000);

it("reviews ORM pending snapshots, retains partial progress and promotes both SQL directions together", async () => {
  const { cli, read, write, file } = await project("hexagonal", ["orm"]);
  cli("res Book --register");
  const source = "src/infrastructure/persistence/entities/BookEntity.ts";
  write(
    source,
    read(source).replace(
      "name: Column.string(),",
      "name: Column.string(), price: Column.integer(), active: Column.boolean(),",
    ),
  );
  cli("migration:generate metadata");
  const dir = "migrations/sqlite/000003_metadata/";
  const command = "migration:review 000003_metadata";
  const pending = read(dir + "schema.pending.json");
  expect(cli(command)).toContain("books.price");
  expect(cli(command + " --approve", false)).toContain("up.sql");
  const up =
    read(dir + "up.sql") +
    '\nALTER TABLE "books" ADD COLUMN "price" INTEGER NOT NULL;\nALTER TABLE "books" ADD COLUMN "active" INTEGER NOT NULL;\n';
  write(dir + "up.sql", up);
  expect(cli(command + " --approve", false)).toContain("down.sql");
  write(
    dir + "down.sql",
    'ALTER TABLE "books" DROP COLUMN "active";\nALTER TABLE "books" DROP COLUMN "price";\n',
  );
  write(dir + "schema.pending.json", "{}");
  expect(cli(command + " --approve", false)).toContain("schema");
  write(dir + "schema.pending.json", pending);
  cli(command + " --approve --item 1");
  expect(read(dir + "up.sql")).toBe(up);
  expect(existsSync(file(dir + "schema.json"))).toBe(false);
  expect(cli("migration:generate", false)).toContain("pending");
  cli(command + " --approve --dry-run");
  expect(read(dir + "schema.pending.json")).toBe(pending);
  cli(command + " --approve");
  expect(read(dir + "schema.json")).toBe(pending);
  expect(existsSync(file(dir + "schema.pending.json"))).toBe(false);
  expect(existsSync(file(dir + "review.pending.json"))).toBe(false);
  expect(read(dir + "up.sql")).not.toMatch(/INCOMPLETE|TODO/);
  expect(existsSync(file("app.sqlite"))).toBe(false);
  expect(cli("migration:generate")).toContain("No changes");
  cli("migration:up");
  expect(cli("migration:status")).toContain("applied  000003_metadata");
  write(
    source,
    read(source).replace("name: Column.string(),", "title: Column.string(),"),
  );
  cli("migration:generate rename");
  const rename = "migrations/sqlite/000004_rename/";
  write(
    rename + "up.sql",
    'ALTER TABLE "books" RENAME COLUMN "name" TO "title";',
  );
  write(
    rename + "down.sql",
    'ALTER TABLE "books" RENAME COLUMN "title" TO "name";',
  );
  cli("migration:review 000004_rename --approve");
  cli("migration:up");
  expect(cli("migration:down --yes")).toContain("000004_rename");
}, 20000);

it("reviews matching targets atomically and refuses ambiguous item selections", async () => {
  const { cli, read, write, file } = await project("base", [
    "database",
    "mongodb",
  ]);
  cli("res Product --register --all-dialects");
  const src = "src/entities/Product.ts";
  write(src, read(src).replace("name: string;", "title: string;"));
  cli("migration:generate rename --all --all-dialects");
  const command = "migration:review 000002_rename --all --all-dialects";
  const output = cli(command);
  for (const target of ["sqlite", "mysql", "postgres", "mongodb"])
    expect(output).toContain(target);
  const path = (target: string) =>
    "migrations/" + target + "/versions/000002_rename.json";
  for (const target of ["sqlite", "postgres", "mysql"]) {
    const plan = JSON.parse(read(path(target)));
    const q = target === "mysql" ? "`" : '"';
    plan.up.sql = [
      'ALTER TABLE "products" RENAME COLUMN "name" TO "title";'.replaceAll(
        '"',
        q,
      ),
    ];
    plan.down.sql = [
      'ALTER TABLE "products" RENAME COLUMN "title" TO "name";'.replaceAll(
        '"',
        q,
      ),
    ];
    write(path(target), JSON.stringify(plan));
  }
  const original = read(path("mongodb"));
  expect(cli(command + " --interactive", false, "all\n")).toContain(
    "cancelled",
  );
  expect(JSON.parse(read(path("sqlite"))).review.length).toBe(2);
  const bad = JSON.parse(original);
  bad.down.validator = bad.up.validator;
  write(path("mongodb"), JSON.stringify(bad));
  cli(command + " --approve", false);
  expect(JSON.parse(read(path("sqlite"))).review.length).toBe(2);
  write(path("mongodb"), original);
  cli(command + " --approve --item 1", false);
  cli(command + " --approve");
  expect(cli("migration:review --all --all-dialects")).toContain(
    "No migrations to review",
  );
  expect(existsSync(file("app.sqlite"))).toBe(false);
  for (const bad of [
    "migration:review --approve",
    "migration:review --item 2",
    "migration:review --steps 2",
    "migration:review ../bad",
    "migration:review --approve --interactive",
    "migration:review --yes",
    "migration:up --approve",
    "migration:generate --item 1",
    "migration:status --interactive",
  ])
    cli(bad, false);
  expect((await project()).cli("migration:review")).toContain("No migrations");
}, 20000);

it("reviews SQL type changes against the selected dialect without a database", async () => {
  const { cli, read, write, file } = await project("base", ["database"]);
  cli("res Product --register --all-dialects");
  const source = "src/entities/Product.ts";
  write(source, read(source).replace("name: string;", "name: number | null;"));
  cli("migration:generate alter --all-dialects");
  const command = "migration:review 000002_alter --approve";
  for (const driver of ["postgres", "mysql"]) {
    write(".env", "DATABASE_URL=" + driver + "://localhost/unused\n");
    const path = "migrations/" + driver + "/versions/000002_alter.json";
    const plan = JSON.parse(read(path));
    const pg = 'ALTER TABLE "products" ALTER COLUMN "name" ';
    const mysql = "ALTER TABLE `products` MODIFY COLUMN `name` ";
    plan.up.sql =
      driver === "postgres"
        ? [pg + "TYPE DOUBLE PRECISION;", pg + "DROP NOT NULL;"]
        : [mysql + "DOUBLE PRECISION NULL;"];
    plan.down.sql =
      driver === "postgres"
        ? [pg + "TYPE VARCHAR(255);"]
        : [mysql + "VARCHAR(255);"];
    write(path, JSON.stringify(plan));
    expect(cli(command, false)).toContain("down.sql");
    plan.down.sql =
      driver === "postgres"
        ? [pg + "TYPE VARCHAR(255);", pg + "SET NOT NULL;"]
        : [mysql + "VARCHAR(255) NOT NULL;"];
    write(path, JSON.stringify(plan));
    cli(command);
    expect(JSON.parse(read(path)).review).toEqual([]);
  }
  expect(
    JSON.parse(read("migrations/sqlite/versions/000002_alter.json")).review,
  ).toHaveLength(1);
  expect(existsSync(file("app.sqlite"))).toBe(false);
}, 15000);

it("reviews ORM indexes once for a shared SQL table and rejects unrelated edits", async () => {
  const { cli, read, write } = await project("hexagonal", ["database", "orm"]);
  cli("res Book --register");
  const src = "src/infrastructure/persistence/entities/BookEntity.ts";
  write(
    src,
    read(src).replace(
      "name: Column.string(),",
      "name: Column.string().index(),",
    ),
  );
  cli("migration:generate add_index --all");
  const command = "migration:review 000003_add_index";
  const listing = cli(command + " --all");
  expect(listing.match(/review  000003_add_index/g)).toHaveLength(1);
  const path = "migrations/sqlite/000003_add_index/up.sql";
  const up = read(path);
  for (const extra of [
    "-- TODO needs manual work",
    "SELECT 1;",
    "COMMIT;",
    'DROP TABLE "users";',
  ]) {
    write(path, up + "\n" + extra);
    expect(cli(command + " --persistence database --approve", false)).toContain(
      "up.sql",
    );
  }
  write(path, up);
  cli(command + " --approve --persistence database");
  expect(cli("migration:review --all")).toContain("No migrations to review");
}, 15000);

it("simulates a SQL rename through up, down and up without touching the application or review state", async () => {
  const { cli, read, write, file } = await project("base", ["database"]);
  cli("res Product --register");
  write("app.sqlite", "not a database");
  const src = "src/entities/Product.ts";
  write(src, read(src).replace("name: string;", "title: string;"));
  cli("migration:generate rename");
  const path = "migrations/sqlite/versions/000002_rename.json";
  const plan = JSON.parse(read(path));
  const cmd = "migration:review 000002_rename --simulate";
  expect(cli(cmd, false)).toContain("up.sql");
  plan.up.sql = ['ALTER TABLE "products" RENAME COLUMN "name" TO "title";'];
  plan.down.sql = ['ALTER TABLE "products" RENAME COLUMN "title" TO "name";'];
  write(path, JSON.stringify(plan));
  const preview = cli("migration:review --simulate");
  expect(preview).toContain("Simulation passed");
  expect(preview).toContain("up → down → up");
  expect(preview).toContain("2 fixture");
  expect(read(path)).toBe(JSON.stringify(plan));
  cli(cmd + " --approve --dry-run");
  expect(read(path)).toBe(JSON.stringify(plan));
  cli(cmd + " --approve --item 1");
  const partial = read(path);
  expect(JSON.parse(partial).review.length).toBe(1);
  cli(cmd);
  expect(read(path)).toBe(partial);
  cli(cmd + " --approve");
  expect(JSON.parse(read(path)).review).toEqual([]);
  expect(cli(cmd)).toContain("Simulation passed");
  expect(read("app.sqlite")).toBe("not a database");
  expect(existsSync(file("migrations/sqlite/.generating"))).toBe(false);
  cli("migration:up --simulate", false);
}, 15000);

it("reports schema changes, steps and cleanup in standalone HTML and versioned JSON", async () => {
  const { cli, read, file } = await project("base", ["database"]);
  cli("res Product --register");
  const command = "migration:review --simulate";
  cli(command);
  const dir = ".stele/reports/migrations";
  expect(existsSync(file(dir))).toBe(false);
  const output = cli(command + " --report");
  expect(output).toContain(dir + "/latest/report.html");
  const json = read(dir + "/latest/report.json");
  const data = JSON.parse(json);
  expect(data).toMatchObject({
    schemaVersion: 1,
    status: "passed",
    summary: { passed: 1, failed: 0 },
    sampling: null,
  });
  const run = data.simulations[0];
  expect(run).toMatchObject({
    driver: "database",
    engine: "sqlite",
    version: "000001_create_products",
    status: "passed",
    rows: 0,
  });
  expect(run.changes).toContainEqual(
    expect.objectContaining({
      kind: "column",
      name: "products.name",
      action: "added",
    }),
  );
  expect(
    run.steps
      .filter((step: { name: string }) =>
        ["up", "down", "second up"].includes(step.name),
      )
      .map((step: { name: string }) => step.name),
  ).toEqual(["up", "down", "second up"]);
  expect(
    run.steps.every(
      (step: { durationMs: number; status: string }) =>
        step.durationMs >= 0 && step.status === "passed",
    ),
  ).toBe(true);
  expect(run.cleanup[0].status).toBe("passed");
  expect(read(dir + "/" + data.id + "/report.json")).toBe(json);
  const html = read(dir + "/latest/report.html");
  expect(html).toContain("<details");
  expect(html).toContain("products.name");
  expect(html).not.toContain("https://");
  expect(read(dir + "/" + data.id + "/report.html")).toBe(html);
  cli(command + " --report --dry-run");
  expect(JSON.parse(read(dir + "/latest/report.json")).id).not.toBe(data.id);
  expect(read(dir + "/" + data.id + "/report.json")).toBe(json);
  expect(read(".gitignore")).toContain(".stele/reports/");
}, 15000);

it("updates the baseline after confirmation, keeps timestamped versions and prefers it over latest", async () => {
  const { cli, read, file } = await project("base", ["database"]);
  cli("res Product --register");
  const cmd = "migration:review --simulate --report";
  const update = cmd + " --update-baseline";
  const dir = ".stele/baselines/migrations";
  const active = dir + "/current.json";
  const latest = ".stele/reports/migrations/latest/report.json";
  expect(cli(update + " --dry-run")).toContain("Would update baseline");
  expect(existsSync(file(active))).toBe(false);
  expect(cli(update, false, "n\n")).toContain("cancelled");
  expect(existsSync(file(active))).toBe(false);
  expect(cli(update, true, "yes\n")).toContain("Updated baseline");
  const first = JSON.parse(read(active));
  expect(first.id).toBe(JSON.parse(read(latest)).id);
  expect(first.decision).toMatchObject({
    previousId: null,
    confirmation: "interactive",
    forced: false,
  });
  const firstVersion = read(dir + "/history/" + first.id + ".json");
  expect(firstVersion).toBe(read(active));
  cli(cmd);
  cli(cmd + " --compare");
  expect(JSON.parse(read(latest)).comparison.baseline).toEqual({
    source: "active",
    id: first.id,
  });
  cli(update + " --yes --compare");
  const next = JSON.parse(read(active));
  expect(next.id).not.toBe(first.id);
  expect(next.decision).toMatchObject({
    previousId: first.id,
    confirmation: "yes",
    comparison: { summary: { matched: 1 } },
  });
  expect(read(dir + "/history/" + first.id + ".json")).toBe(firstVersion);
  expect(readdirSync(file(dir + "/history"))).toHaveLength(2);
  const baselineRules = read(".gitignore")
    .split("\n")
    .filter((rule) => rule.includes(".stele/baselines"));
  expect(baselineRules).toEqual([dir + "/.cleanup/"]);
}, 20000);

it("updates the baseline selectively per migration with a configured destination and per-run sampling", async () => {
  const { cli, read, write, run } = await project("base", ["database"]);
  cli("res Product --register");
  cli("migration:up");
  run([
    "-e",
    `import {Database} from "bun:sqlite"; const db=new Database("app.sqlite");db.run("INSERT INTO products(id,name) VALUES ('private-id','private-name')");db.close();`,
  ]);
  write(
    "stele.config.ts",
    'export default {drivers:["database"],simulation:{comparison:{baseline:"references/main.json",durationIncreasePercent:100000}}}',
  );
  const cmd = "migration:review --simulate --report";
  const update = cmd + " --update-baseline --yes";
  cli(update);
  const path = "references/main.json";
  const first = JSON.parse(read(path));
  const src = "src/entities/Product.ts";
  write(
    src,
    read(src).replace("name: string;", "name: string; price?: number;"),
  );
  cli("migration:generate price");
  cli(update + " --sample 1 --sample-from-app --compare");
  const next = JSON.parse(read(path));
  expect(next.simulations).toHaveLength(2);
  expect(next.simulations[0]).toEqual(first.simulations[0]);
  expect(next.simulations[1]).toMatchObject({
    version: "000002_price",
    sampled: 1,
    sampling: { source: "application", limit: 1 },
  });
  expect(next.decision.retained).toBe(1);
  expect(read(path)).not.toContain("private-");
  cli(cmd + " 000001_create_products --compare --strict");
  const comparison = JSON.parse(
    read(".stele/reports/migrations/latest/report.json"),
  ).comparison;
  expect(comparison.summary).toMatchObject({
    matched: 1,
    missing: 0,
    warning: 0,
  });
  expect(comparison.entries[0].timingSkipped).toBeNull();
}, 15000);

it("updates the baseline only after an authorized comparison override and never after simulation failure", async () => {
  const { cli, read, write, file } = await project("base", ["database"]);
  cli("res Product --register");
  const cmd = "migration:review --simulate --report --update-baseline --yes";
  cli(cmd);
  const path = ".stele/baselines/migrations/current.json";
  const original = JSON.parse(read(path));
  original.simulations[0].durationMs = 0.01;
  write(path, JSON.stringify(original));
  write(
    "stele.config.ts",
    'export default {drivers:["database"],simulation:{comparison:{severity:{duration:"critical"}}}}',
  );
  expect(cli(cmd, false)).toContain("critical");
  expect(read(path)).toBe(JSON.stringify(original));
  cli(cmd + " --force", false);
  expect(readdirSync(file(".stele/baselines/migrations/history"))).toHaveLength(
    1,
  );
  cli(cmd + " --force --reason index_added");
  const updated = read(path);
  expect(JSON.parse(updated).decision).toMatchObject({
    forced: true,
    reason: "index_added",
    comparison: { blocked: true },
  });
  cli(cmd + " --force --reason retry --sample 1 --sample-from-app", false);
  expect(read(path)).toBe(updated);
  expect(readdirSync(file(".stele/baselines/migrations/history"))).toHaveLength(
    2,
  );
}, 15000);

it("keeps interactive approval and baseline confirmation in the same transaction", async () => {
  const { cli, read, write, file } = await project("base", ["database"]);
  cli("res Product --register");
  const src = "src/entities/Product.ts";
  write(src, read(src).replace("name: string;", "title: string;"));
  cli("migration:generate rename");
  const path = "migrations/sqlite/versions/000002_rename.json";
  const plan = JSON.parse(read(path));
  plan.up.sql = ['ALTER TABLE "products" RENAME COLUMN "name" TO "title";'];
  plan.down.sql = ['ALTER TABLE "products" RENAME COLUMN "title" TO "name";'];
  write(path, JSON.stringify(plan));
  const cmd =
    "migration:review 000002_rename --simulate --report --update-baseline --interactive";
  const active = ".stele/baselines/migrations/current.json";
  for (const input of ["all\nn\n", "all\n"]) {
    expect(cli(cmd, false, input)).toContain("cancelled");
    expect(read(path)).toBe(JSON.stringify(plan));
    expect(existsSync(file(active))).toBe(false);
  }
  cli(cmd, true, "all\nyes\n");
  expect(JSON.parse(read(path)).review).toEqual([]);
  expect(JSON.parse(read(active)).decision.confirmation).toBe("interactive");
}, 15000);

it("checks both the active baseline and an explicit comparison without overwriting the external file", async () => {
  const { cli, read, write } = await project("base", ["database"]);
  const update = "migration:review --simulate --report --update-baseline --yes";
  cli(update, false);
  cli("res Product --register");
  cli(update);
  const active = ".stele/baselines/migrations/current.json";
  const latest = ".stele/reports/migrations/latest/report.json";
  const external = JSON.parse(read(latest));
  external.id = "external";
  external.simulations[0].durationMs = 100000;
  write("external.json", JSON.stringify(external));
  const prior = JSON.parse(read(active));
  prior.simulations[0].durationMs = 0.01;
  write(active, JSON.stringify(prior));
  const compare = update + " --compare external.json --strict";
  cli(compare, false);
  expect(read(active)).toBe(JSON.stringify(prior));
  expect(JSON.parse(read(latest))).toMatchObject({
    status: "failed",
    comparison: { blocked: false },
    baselineComparison: { blocked: true },
  });
  cli(compare + " --force --reason maintenance");
  expect(JSON.parse(read(active)).decision).toMatchObject({
    comparison: { baseline: { id: prior.id }, blocked: true },
    requestedComparison: { baseline: { id: "external" }, blocked: false },
  });
  expect(read("external.json")).toBe(JSON.stringify(external));
}, 15000);

it("rejects unsafe baseline targets, unrelated files and invalid update options", async () => {
  const { cli, write, read, file } = await project("base", ["database"]);
  cli("res Product --register");
  const report = "migration:review --simulate --report";
  const update = report + " --update-baseline --yes";
  for (const command of [
    "migration:review --update-baseline",
    "migration:review --simulate --update-baseline",
    "migration:up --update-baseline",
    report + " --yes",
    report + " --force --reason bypass",
    report + " --reason wrong",
    update + " --force --reason=",
  ])
    cli(command, false);
  write("unrelated.json", '{"important":true}');
  symlinkSync(file("unrelated.json"), file("unsafe.json"));
  for (const baseline of [
    "../out.json",
    "unrelated.json",
    "unsafe.json",
    ".git/test.json",
    ".stele/reports/migrations/latest/report.json",
  ]) {
    write(
      "stele.config.ts",
      "export default " +
        JSON.stringify({
          drivers: ["database"],
          simulation: { comparison: { baseline } },
        }),
    );
    cli(update, false);
  }
  expect(read("unrelated.json")).toBe('{"important":true}');
}, 15000);

// Change only the decision time. The CLI must never use filesystem mtimes,
// which change when an archive is checked out on a different machine.
function ageDecision(json: string, days: number) {
  const data = JSON.parse(json);
  data.decision.updatedAt = new Date(
    Date.now() - days * 86400000,
  ).toISOString();
  return JSON.stringify(data);
}

async function trashProject() {
  const app = await project("base", ["database"]);
  const { cli, read, write } = app;
  const dir = "refs/";
  const configure = (keep: number) =>
    write(
      "stele.config.ts",
      "export default " +
        JSON.stringify({
          drivers: ["database"],
          simulation: {
            comparison: {
              baseline: dir + "active.json",
              retention: {
                keep,
                olderThanDays: 60,
                trashRetentionDays: 14,
              },
            },
          },
        }),
    );
  configure(1);
  cli("res Product --register");
  const update = "migration:review --simulate --report --update-baseline --yes";
  const ids: string[] = [];
  for (const days of [130, 120, 0]) {
    cli(update);
    const raw = read(dir + "active.json");
    const { id } = JSON.parse(raw);
    if (days) {
      write(dir + "history/" + id + ".json", ageDecision(raw, days));
      ids.push(id);
    }
  }
  cli("migration:review --prune-baselines --yes");
  const trash = dir + "trash/";
  const times = ids.map((id, i) => {
    const path = trash + id + ".receipt.json";
    const meta = JSON.parse(read(path));
    meta.movedAt = new Date(
      Date.now() - (i === 0 ? 19 : 3) * 86400000,
    ).toISOString();
    write(path, JSON.stringify(meta));
    return meta.movedAt;
  });
  return {
    ...app,
    configure,
    dir,
    trash,
    expired: ids[0]!,
    recent: ids[1]!,
    times,
  };
}

it("lists trash in retention order, filters before pagination and never purges eligible files", async () => {
  const { cli, read, file, dir, trash, expired, recent, times, configure } =
    await trashProject();
  const list = "migration:review --list-baselines --trash";
  const before = () => [
    ...readdirSync(file(trash))
      .sort()
      .map((f) => read(trash + f)),
    read(dir + "active.json"),
    read(".stele/reports/migrations/latest/report.json"),
    ...readdirSync(file(dir + "pruning")),
  ];
  const original = before();
  const output = cli(list + " --verbose");
  expect(output).toContain("Baseline trash");
  expect(output).toContain("purge-eligible");
  expect(output).toContain("--restore-baseline " + expired);
  const page = JSON.parse(cli(list + " --json"));
  expect(page).toMatchObject({
    trash: true,
    sort: "trashed-at",
    trashRetentionDays: 14,
    total: 2,
    summary: { recoverable: 2, purgeEligible: 1, invalid: 0 },
    entries: [
      {
        id: recent,
        status: "recoverable",
        integrity: "verified",
        trashedAt: times[1],
        remainingDays: 11,
        purgeEligible: false,
        purgeReason: "gracePeriod",
      },
      {
        id: expired,
        status: "purge-eligible",
        integrity: "verified",
        trashedAt: times[0],
        remainingDays: 0,
        purgeEligible: true,
        purgeReason: "eligible",
      },
    ],
  });
  expect(page.entries[0].expiresAt).toBe(
    new Date(Date.parse(times[1]) + 14 * 86400000).toISOString(),
  );
  expect(page.summary.bytes).toBe(
    readdirSync(file(trash)).reduce(
      (n, f) => n + Buffer.byteLength(read(trash + f)),
      0,
    ),
  );
  const sorted = JSON.parse(cli(list + " --json --sort expires-at --limit 1"));
  expect(sorted.entries[0].id).toBe(expired);
  expect(sorted.summary).toEqual(page.summary);
  expect(
    JSON.parse(cli(list + " --json --sort expires-at --offset 1")).entries[0]
      .id,
  ).toBe(recent);
  expect(JSON.parse(cli(list + " --json 000002_nonexistent")).total).toBe(0);
  expect(before()).toEqual(original);
  configure(3);
  const protectedPage = JSON.parse(cli(list + " --json --sort expires-at"));
  expect(protectedPage.entries[0]).toMatchObject({
    remainingDays: 0,
    purgeEligible: false,
    purgeReason: "retention",
    status: "recoverable",
  });
  expect(cli("migration:review --prune-baselines --dry-run")).toContain(
    "0 to purge",
  );
  configure(1);
  const restore = page.entries[1].restoreCommand;
  expect(restore).toContain("--persistence database");
  cli(restore.replace(/^stele /, "") + " --yes");
  expect(JSON.parse(read(dir + "active.json")).decision.restoredFromId).toBe(
    expired,
  );
  expect(JSON.parse(cli(list + " --json")).total).toBe(1);
}, 20000);

it("protects trash used as a comparison and rechecks engine policy, active sources and duplicate IDs", async () => {
  const { cli, read, write, dir, trash, expired, recent } =
    await trashProject();
  const list =
    "migration:review --list-baselines --trash --sort expires-at --json";
  const active = dir + "active.json";
  const baseline = JSON.parse(read(active));
  const config = read("stele.config.ts");
  const first = () => JSON.parse(cli(list)).entries[0];
  const comparison = JSON.parse(
    cli(list + " --simulate --report --compare " + trash + expired + ".json"),
  );
  expect(comparison.entries[0]).toMatchObject({
    id: expired,
    purgeEligible: false,
    purgeReason: "active",
  });
  const settings = JSON.parse(config.replace("export default ", ""));
  settings.simulation.comparison.retention.engines = {
    sqlite: { olderThanDays: 180 },
  };
  write("stele.config.ts", "export default " + JSON.stringify(settings));
  expect(first()).toMatchObject({
    purgeEligible: false,
    purgeReason: "retention",
  });
  write("stele.config.ts", config);
  baseline.simulations[0].sourceReportId = expired;
  write(active, JSON.stringify(baseline));
  expect(first()).toMatchObject({
    purgeEligible: false,
    purgeReason: "active",
  });
  write(active, "{broken");
  expect(first()).toMatchObject({
    purgeEligible: false,
    purgeReason: "blocked",
    restoreCommand: null,
  });
  write(active, read(dir + "history/" + baseline.id + ".json"));
  write(dir + "history/" + expired + ".json", read(trash + expired + ".json"));
  const page = JSON.parse(cli(list));
  expect(page.entries[0].id).toBe(recent);
  expect(page.entries[1]).toMatchObject({
    id: expired,
    integrity: "duplicate",
    purgeEligible: false,
    restoreCommand: null,
  });
  expect(cli("migration:review --prune-baselines --dry-run")).toContain(
    "0 to purge",
  );
}, 15000);

it("diagnoses altered trash files and missing, invalid or orphan receipts without exposing data", async () => {
  const { cli, read, write, file, trash, expired, recent } =
    await trashProject();
  const id = (n: number) => "2020-01-0" + n + "T00-00-00.000Z-abcd1234";
  const data = JSON.parse(read(trash + recent + ".json"));
  const copy = (n: number) =>
    write(
      trash + id(n) + ".json",
      JSON.stringify({
        ...data,
        id: id(n),
        decision: { ...data.decision, simulationId: id(n) },
      }),
    );
  write(trash + expired + ".json", read(trash + expired + ".json") + " ");
  write(trash + recent + ".receipt.json", "{private-receipt");
  copy(1);
  write(trash + id(2) + ".receipt.json", "{private-orphan");
  write(trash + id(3) + ".json", "{private-archive");
  symlinkSync(file(trash + recent + ".json"), file(trash + id(4) + ".json"));
  const list = "migration:review --list-baselines --trash";
  const raw = cli(list + " --json");
  expect(raw + cli(list + " --verbose")).not.toContain("private-");
  const page = JSON.parse(raw);
  expect(page.summary).toMatchObject({
    recoverable: 0,
    purgeEligible: 0,
    invalid: 6,
  });
  const issues = Object.fromEntries(
    page.entries.map((e: { id: string; integrity: string }) => [
      e.id,
      e.integrity,
    ]),
  );
  expect(issues).toEqual({
    [expired]: "modified",
    [recent]: "invalid-receipt",
    [id(1)]: "missing-receipt",
    [id(2)]: "orphan-receipt",
    [id(3)]: "invalid-archive",
    [id(4)]: "invalid-archive",
  });
  for (const entry of page.entries)
    expect(entry).toMatchObject({
      restoreCommand: null,
      purgeEligible: false,
      status: "invalid",
      targets: [],
    });
}, 15000);

it("includes the same trash page, scoped restore command and integrity checks in both simulation reports", async () => {
  const { cli, read, write, file, trash, expired, recent } =
    await trashProject();
  write(trash + recent + ".receipt.json", "{private-receipt");
  const cmd =
    "migration:review 000001_create_products --persistence database --list-baselines --trash --sort expires-at --json";
  const expected = JSON.parse(cli(cmd));
  const combined = cmd + " --simulate --report --report-dir artifacts";
  expect(JSON.parse(cli(combined))).toEqual(expected);
  expect(JSON.parse(read("artifacts/latest/report.json")).baselines).toEqual(
    expected,
  );
  const html = read("artifacts/latest/report.html");
  expect(html).toContain("Baseline trash");
  expect(html).toContain("invalid-receipt");
  expect(html).not.toContain("private-receipt");
  expect(html).toContain(expected.entries[0].restoreCommand);
  expect(expected.entries[0].restoreCommand).toContain(
    "000001_create_products",
  );
  expect(expected.entries[0].restoreCommand).toContain(expired);
  cli(combined + " --sample 1 --sample-from-app", false);
  expect(JSON.parse(read("artifacts/latest/report.json"))).toMatchObject({
    status: "failed",
    baselines: expected,
  });
  expect(readdirSync(file(trash))).toHaveLength(4);
}, 15000);

it("accepts --trash only on listings and checks the baseline sort order", async () => {
  const { cli, file } = await project("base", ["database"]);
  const list = "migration:review --list-baselines";
  for (const bad of [
    "migration:up --trash",
    "migration:review --trash",
    "migration:review --prune-baselines --trash",
    list + " --sort expires-at",
    list + " --trash --sort bad",
    list + " --trash --trash",
    list + " --trash --yes",
    list + " --trash --simulate --report --update-baseline",
  ])
    cli(bad, false);
  expect(
    JSON.parse(cli(list + " --trash --json --sort trashed-at")),
  ).toMatchObject({ total: 0, entries: [], summary: { bytes: 0 } });
  expect(existsSync(file(".stele/baselines"))).toBe(false);
}, 15000);

async function restorationJournals() {
  const app = await trashProject();
  const { cli, read, write, dir, expired, recent } = app;
  const restore = "migration:review --yes --json --restore-trash ";
  const first = JSON.parse(cli(restore + expired));
  const last = JSON.parse(cli(restore + recent));
  const journal = JSON.parse(read(first.journal));
  journal.confirmedAt = new Date(Date.now() - 120 * 86400000).toISOString();
  const old = JSON.stringify(journal);
  write(first.journal, old);
  const configureRetention = (restorationRetention: unknown) =>
    write(
      "stele.config.ts",
      "export default " +
        JSON.stringify({
          drivers: ["database"],
          simulation: {
            comparison: {
              baseline: dir + "active.json",
              retention: { keep: 1, olderThanDays: 1, trashRetentionDays: 1 },
              restorationRetention,
            },
          },
        }),
    );
  const destination = dir + "restoration-trash/" + journal.id;
  return {
    ...app,
    configureRetention,
    old,
    first: first.journal as string,
    last: last.journal as string,
    sourceId: journal.id as string,
    destination: destination + ".json",
    receipt: destination + ".receipt.json",
    audit: dir + "restoration-pruning/",
  };
}

it("prune-restorations previews, confirms and audits only eligible restoration journals, then purges on a later pass", async () => {
  const {
    cli,
    file,
    read,
    write,
    dir,
    first,
    last,
    old,
    sourceId,
    configureRetention,
    destination,
    receipt,
    audit,
  } = await restorationJournals();
  const cmd = "migration:review --prune-restorations";
  const run = (flags: string) =>
    JSON.parse(cli(cmd + " --json " + flags.trim()));
  const state = () => [
    read(dir + "active.json"),
    read(last),
    read(".stele/reports/migrations/latest/report.json"),
    ...["history", "pruning", "trash"].flatMap((folder) =>
      readdirSync(file(dir + folder))
        .sort()
        .map((f) => read(dir + folder + "/" + f)),
    ),
  ];
  const before = state();
  expect(run("--dry-run")).toMatchObject({
    operation: "prune-restorations",
    status: "dry-run",
    summary: { total: 2, trash: 0 },
    retention: {
      trashRetentionDays: 30,
      engines: { sqlite: { keep: 10, olderThanDays: 90 } },
    },
  });
  configureRetention({
    keep: 1,
    olderThanDays: 90,
    trashRetentionDays: 14,
    engines: { sqlite: { olderThanDays: 180 } },
  });
  expect(run("--yes").summary.trash).toBe(0);
  const flags =
    " --keep 1 --older-than 90d --persistence database 000001_create_products";
  expect(run(flags + " --dry-run --yes")).toMatchObject({
    status: "dry-run",
    summary: {
      total: 2,
      trash: 1,
      trashBytes: Buffer.byteLength(old),
      purge: 0,
      protected: 1,
    },
  });
  expect(
    run("--yes --older-than 90d 000002_nonexistent").summary.protectedBy
      .outOfScope,
  ).toBe(2);
  expect(cli(cmd + flags, false, "n\n")).toContain("cancelled");
  expect(cli(cmd + flags, false, "")).toContain("cancelled");
  expect(read(first)).toBe(old);
  expect(existsSync(file(destination))).toBe(false);
  expect(existsSync(file(audit))).toBe(false);
  const moved = JSON.parse(cli(cmd + flags + " --json", true, "yes\n"));
  expect(moved).toMatchObject({
    status: "completed",
    summary: { trash: 1, purge: 0 },
  });
  expect(moved.journal.startsWith(audit)).toBe(true);
  expect(JSON.parse(read(moved.journal))).toMatchObject({
    operation: "prune-restorations",
    confirmation: "interactive",
    entries: moved.entries,
  });
  expect(read(destination)).toBe(old);
  expect(existsSync(file(first))).toBe(false);
  expect(
    JSON.parse(cli("migration:review --list-restorations --json")).total,
  ).toBe(1);
  const meta = JSON.parse(read(receipt));
  expect(meta).toMatchObject({
    kind: "stele-restoration-trash",
    schemaVersion: 1,
    id: sourceId,
    sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
  meta.movedAt = new Date(Date.now() - 3 * 86400000).toISOString();
  write(receipt, JSON.stringify(meta));
  expect(run(flags + " --yes").summary.protectedBy.gracePeriod).toBe(1);
  meta.movedAt = new Date(Date.now() - 15 * 86400000).toISOString();
  write(receipt, JSON.stringify(meta));
  expect(run("--yes").summary.purge).toBe(0);
  const preview = run(flags + " --dry-run");
  expect(preview.summary).toMatchObject({
    purge: 1,
    purgeBytes: Buffer.byteLength(old) + Buffer.byteLength(read(receipt)),
  });
  expect(cli(cmd + flags, false, "n\n")).toContain("cancelled");
  expect(read(destination)).toBe(old);
  expect(run(flags + " --yes")).toMatchObject({
    status: "completed",
    summary: { trash: 0, purge: 1 },
  });
  expect(existsSync(file(destination))).toBe(false);
  expect(existsSync(file(receipt))).toBe(false);
  expect(readdirSync(file(audit))).toHaveLength(2);
  expect(state()).toEqual(before);
}, 25000);

it("prune-restorations counts a batch once per exact migration target", async () => {
  const { cli, read, write, last, old } = await restorationJournals();
  const batch = JSON.parse(read(last));
  const previous = JSON.parse(old);
  batch.selection = "all-matching";
  batch.entries.push(previous.entries[0]);
  batch.summary.bytes += previous.summary.bytes;
  batch.summary.total = batch.summary.selected = batch.summary.restored = 2;
  write(last, JSON.stringify(batch));
  const preview = (keep: number) =>
    JSON.parse(
      cli(
        "migration:review --prune-restorations --dry-run --json --keep " + keep,
      ),
    );
  expect(preview(2).summary).toMatchObject({
    trash: 0,
    protectedBy: { retention: 2 },
  });
  expect(preview(1).summary.trash).toBe(1);
  for (const entry of batch.entries)
    entry.targets = ["database/sqlite/000002_adjust"];
  write(last, JSON.stringify(batch));
  expect(preview(1).summary).toMatchObject({
    trash: 0,
    protectedBy: { retention: 2 },
  });
}, 15000);

it("prune-restorations protects malformed, conflicting and altered journals without leaking file contents", async () => {
  const {
    cli,
    file,
    read,
    write,
    dir,
    first,
    old,
    destination,
    receipt,
    audit,
  } = await restorationJournals();
  const cmd =
    "migration:review --prune-restorations --keep 1 --older-than 1d --yes --json";
  const path = (n: number) =>
    dir + "restorations/2022-01-0" + n + "T00-00-00.000Z-abcd1234.json";
  write(path(1), "{private-journal");
  symlinkSync(file(first), file(path(2)));
  const forged = JSON.parse(old);
  forged.id = "2022-01-03T00-00-00.000Z-abcd1234";
  forged.summary.restored = 200;
  write(path(3), JSON.stringify(forged));
  const moved = JSON.parse(cli(cmd));
  expect(moved.summary).toMatchObject({
    trash: 1,
    protectedBy: { invalid: 3 },
  });
  expect(read(moved.journal)).not.toContain("private-journal");
  expect(read(path(1))).toBe("{private-journal");
  const meta = JSON.parse(read(receipt));
  meta.movedAt = new Date(Date.now() - 40 * 86400000).toISOString();
  write(receipt, JSON.stringify(meta));
  write(destination, old + " ");
  expect(JSON.parse(cli(cmd)).entries).toContainEqual(
    expect.objectContaining({ action: "keep", integrity: "modified" }),
  );
  write(destination, old);
  write(receipt, "{private-receipt");
  expect(cli(cmd)).not.toContain("private-");
  write(receipt, JSON.stringify(meta));
  write(first, old);
  expect(JSON.parse(cli(cmd)).status).toBe("unchanged");
  expect(read(destination)).toBe(old);
  expect(read(first)).toBe(old);
  expect(readdirSync(file(audit))).toHaveLength(1);
}, 20000);

it("prune-restorations rechecks the full plan during confirmation", async () => {
  const { file, read, write, first, last, old, destination, audit } =
    await restorationJournals();
  const result = await changeDuringConfirmation(
    file("."),
    ["--prune-restorations", "--keep", "1"],
    () => {
      write(last, read(last) + " ");
    },
  );
  expect(result).toMatchObject({
    status: "blocked",
    operation: "prune-restorations",
  });
  expect(read(first)).toBe(old);
  expect(existsSync(file(destination))).toBe(false);
  expect(existsSync(file(audit))).toBe(false);
}, 15000);

it("prune-restorations publishes simulation reports and blocks writes after failures", async () => {
  const { cli, read, file, write, dir, first, old, audit, destination } =
    await restorationJournals();
  const cmd =
    "migration:review --prune-restorations --keep 1 --yes --simulate --report --report-dir artifacts --json";
  const report = () => JSON.parse(read("artifacts/latest/report.json"));
  const preview = JSON.parse(cli(cmd + " --dry-run"));
  expect(report().pruning).toEqual(preview);
  expect(preview).toMatchObject({
    operation: "prune-restorations",
    status: "dry-run",
    summary: { trash: 1 },
  });
  expect(read("artifacts/latest/report.html")).toContain(
    "Restoration journal pruning",
  );
  cli(cmd + " --sample 1 --sample-from-app", false);
  expect(report()).toMatchObject({
    status: "failed",
    pruning: { status: "blocked" },
  });
  const active = JSON.parse(read(dir + "active.json"));
  active.simulations[0].durationMs = 0.01;
  write(dir + "active.json", JSON.stringify(active));
  cli(cmd + " --compare --strict", false);
  expect(report().pruning.status).toBe("blocked");
  expect(read(first)).toBe(old);
  expect(existsSync(file(audit))).toBe(false);
  const done = JSON.parse(cli(cmd));
  expect(done).toEqual(report().pruning);
  expect(done).toMatchObject({
    status: "completed",
    simulationId: report().id,
  });
  expect(read(destination)).toBe(old);
  expect(read(dir + "active.json")).toBe(JSON.stringify(active));
}, 20000);

it("prune-restorations rejects unsafe combinations and invalid restorationRetention settings", async () => {
  const { cli, write, file } = await project("base", ["database"]);
  const cmd = "migration:review --prune-restorations";
  for (const bad of [
    "migration:up --prune-restorations",
    ...[
      "--prune-restorations",
      "--prune-baselines",
      "--empty-trash",
      "--restore-trash",
      "--list-restorations",
      "--list-baselines",
      "--simulate",
      "--report",
      "--simulate --report --update-baseline",
      "--interactive",
      "--approve 000001_create_products",
      "--keep 0",
      "--older-than 0d",
      "--older-than 1m",
      "--force --reason cleanup",
      "--persistence memory",
      "--limit 1",
    ].map((flag) => cmd + " " + flag),
  ])
    cli(bad, false);
  expect(JSON.parse(cli(cmd + " --json"))).toMatchObject({
    status: "unchanged",
    summary: { total: 0 },
  });
  expect(existsSync(file(".stele/baselines"))).toBe(false);
  for (const restorationRetention of [
    null,
    { keep: 0 },
    { olderThanDays: -1 },
    { trashRetentionDays: 0 },
    { engines: { fake: { keep: 2 } } },
    { engines: { sqlite: { trashRetentionDays: 1 } } },
  ]) {
    write(
      "stele.config.ts",
      "export default " +
        JSON.stringify({
          drivers: ["database"],
          simulation: { comparison: { restorationRetention } },
        }),
    );
    cli(cmd, false);
  }
}, 15000);

const journalTrashCommand = "migration:review --list-restorations --trash";

async function trashedJournals() {
  const app = await restorationJournals();
  const { cli, read, write, dir, expired, sourceId, last, configureRetention } =
    app;
  const second = JSON.parse(read(last));
  second.confirmedAt = new Date(Date.now() - 100 * 86400000).toISOString();
  write(last, JSON.stringify(second));
  cli("migration:review --prune-baselines --yes");
  cli("migration:review --restore-trash " + expired + " --yes");
  configureRetention({ keep: 1, trashRetentionDays: 14 });
  const moved = JSON.parse(
    cli("migration:review --prune-restorations --yes --json"),
  );
  expect(moved.summary.trash).toBe(2);
  const trashDir = dir + "restoration-trash/";
  const movedAt = [sourceId, second.id].map((id, i) => {
    const path = trashDir + id + ".receipt.json";
    const receipt = JSON.parse(read(path));
    receipt.movedAt = new Date(
      Date.now() - (i ? 3 : 20) * 86400000,
    ).toISOString();
    write(path, JSON.stringify(receipt));
    return receipt.movedAt;
  });
  const list = (flags = "") =>
    JSON.parse(cli(journalTrashCommand + " --json" + flags));
  return {
    ...app,
    list,
    trashDir,
    movedAt,
    secondId: second.id,
    auditFile: moved.journal,
  };
}

it("list-restorations --trash sorts, filters and counts before pagination without touching files", async () => {
  const {
    cli,
    list,
    read,
    file,
    dir,
    trashDir,
    expired,
    recent,
    sourceId,
    secondId,
    movedAt,
    auditFile,
    configureRetention,
  } = await trashedJournals();
  const state = () => [
    read(dir + "active.json"),
    read(auditFile),
    read(".stele/reports/migrations/latest/report.json"),
    ...["restorations", "restoration-trash", "history", "trash"].flatMap(
      (folder) =>
        readdirSync(file(dir + folder))
          .sort()
          .map((f) => read(dir + folder + "/" + f)),
    ),
  ];
  const before = state();
  const sizes = readdirSync(file(trashDir)).map((f) =>
    Buffer.byteLength(read(trashDir + f)),
  );
  const page = list();
  expect(page).toMatchObject({
    kind: "restorations",
    trash: true,
    sort: "trashed-at",
    trashRetentionDays: 14,
    total: 2,
    summary: {
      protected: 1,
      purgeEligible: 1,
      invalid: 0,
      bytes: sizes.reduce((a, b) => a + b),
      restored: 2,
    },
    entries: [
      {
        id: secondId,
        status: "protected",
        integrity: "verified",
        trashedAt: movedAt[1],
        remainingDays: 11,
        purgeEligible: false,
        purgeReason: "gracePeriod",
        archives: [{ id: recent }],
      },
      {
        id: sourceId,
        status: "purge-eligible",
        integrity: "verified",
        trashedAt: movedAt[0],
        expiresAt: new Date(
          Date.parse(movedAt[0]!) + 14 * 86400000,
        ).toISOString(),
        remainingDays: 0,
        purgeEligible: true,
        purgeReason: "eligible",
        archives: [{ id: expired }],
      },
    ],
  });
  expect(page.entries[0].archives[0]).not.toHaveProperty("status");
  expect(list(" --sort expires-at --limit 1")).toMatchObject({
    total: 2,
    summary: page.summary,
    entries: [{ id: sourceId }],
  });
  expect(list(" --offset 1 --limit 1").entries[0].id).toBe(sourceId);
  expect(list(" --offset 2").entries).toEqual([]);
  expect(list(" --since 30d").total).toBe(0);
  expect(
    list(" --trashed-since 10d").entries.map((e: { id: string }) => e.id),
  ).toEqual([secondId]);
  expect(
    list(" --since 110d --trashed-since 30d --archive-id " + expired).total,
  ).toBe(0);
  expect(
    list(
      " --persistence database 000001_create_products --archive-id " +
        expired +
        " --limit 1",
    ).entries[0].id,
  ).toBe(sourceId);
  expect(list(" 000002_nonexistent").total).toBe(0);
  expect(
    JSON.parse(cli("migration:review --list-restorations --json")).total,
  ).toBe(1);
  const text = cli(journalTrashCommand + " --verbose");
  for (const field of [
    "Restoration trash",
    "purge-eligible",
    sourceId,
    "database/sqlite/000001_create_products",
    expired,
    "gracePeriod",
    page.entries[0].expiresAt,
  ])
    expect(text).toContain(field);
  expect(state()).toEqual(before);
  configureRetention({ keep: 2, trashRetentionDays: 7 });
  expect(list(" --sort expires-at").entries[0]).toMatchObject({
    remainingDays: 0,
    purgeEligible: false,
    purgeReason: "retention",
  });
  expect(state()).toEqual(before);
}, 25000);

it("list-restorations --trash diagnoses modified, orphan, duplicate and unsafe files without exposing contents", async () => {
  const {
    cli,
    list,
    write,
    file,
    trashDir,
    receipt,
    first,
    destination,
    old,
    read,
    sourceId,
  } = await trashedJournals();
  const path = (n: number) =>
    trashDir + "2020-01-0" + n + "T00-00-00.000Z-abcd1234";
  write(path(1) + ".receipt.json", "{private-receipt");
  write(path(2) + ".json", "{private-log");
  symlinkSync(file(destination), file(path(3) + ".json"));
  write(destination, old + " ");
  const page = list(" --verify --sort expires-at");
  expect(page.summary).toMatchObject({
    invalid: 4,
    protected: 1,
    purgeEligible: 0,
  });
  expect(page.entries[0].integrity).toBe("verified");
  for (const entry of page.entries.slice(1))
    expect(entry).toMatchObject({
      status: "invalid",
      purgeEligible: false,
      archives: [],
      trashedAt: null,
    });
  expect(page.entries.map((e: { integrity: string }) => e.integrity)).toEqual(
    expect.arrayContaining(["orphan-receipt", "invalid-journal", "modified"]),
  );
  expect(JSON.stringify(page)).not.toContain("private-");
  write(destination, old);
  const meta = JSON.parse(read(receipt));
  write(receipt, JSON.stringify({ ...meta, kind: "stele-baseline-trash" }));
  expect(cli(journalTrashCommand)).toContain("invalid-receipt");
  write(receipt, JSON.stringify(meta));
  write(first, old);
  expect(list().entries).toContainEqual(
    expect.objectContaining({ id: sourceId, integrity: "duplicate" }),
  );
  renameSync(file(first), file(first + ".saved"));
  renameSync(file(receipt), file(receipt + ".saved"));
  expect(cli(journalTrashCommand)).toContain("missing-receipt");
}, 20000);

it("list-restorations --trash verifies archive locations and publishes the selected page even on simulation failure", async () => {
  const { cli, list, read, write, expired, dir, destination, receipt } =
    await trashedJournals();
  const before = [read(destination), read(receipt)];
  const page = list(" --verify --sort expires-at --limit 1");
  expect(page.entries[0].archives[0]).toMatchObject({
    id: expired,
    status: "available",
    verification: "sha256",
  });
  const combined =
    journalTrashCommand +
    " --json --verify --sort expires-at --limit 1 --simulate --report --report-dir artifacts";
  expect(JSON.parse(cli(combined))).toEqual(page);
  const report = () => JSON.parse(read("artifacts/latest/report.json"));
  expect(report().restorations).toEqual(page);
  const html = read("artifacts/latest/report.html");
  for (const field of [
    "Restoration trash",
    expired,
    "available",
    "purge-eligible",
    page.entries[0].expiresAt,
  ])
    expect(html).toContain(field);
  cli(combined + " --sample 1 --sample-from-app", false);
  expect(report()).toMatchObject({ status: "failed", restorations: page });
  write(dir + "history/" + expired + ".json", "private-invalid-archive");
  const item = list(" --archive-id " + expired + " --verify").entries[0];
  expect(item.integrity).toBe("verified");
  expect(item.archives[0].status).toBe("invalid");
  expect([read(destination), read(receipt)]).toEqual(before);
}, 20000);

it("list-restorations --trash validates its own filters and handles empty storage", async () => {
  const { cli, file } = await project("base", ["database"]);
  for (const bad of [
    "migration:review --list-baselines --trash --trashed-since 1d",
    "migration:review --list-restorations --trashed-since 1d",
    "migration:review --trashed-since 1d",
    ...[
      "--trashed-since 0d",
      "--trashed-since 1m",
      "--trashed-since 2d --trashed-since 3d",
      "--sort date",
      "--include-baseline-restores",
      "--prune-restorations",
      "--empty-trash",
      "--restore-trash",
      "--yes",
    ].map((f) => journalTrashCommand + " " + f),
  ])
    cli(bad, false);
  expect(
    JSON.parse(cli(journalTrashCommand + " --json --trashed-since 1d")),
  ).toMatchObject({
    total: 0,
    trash: true,
    trashedSinceDays: 1,
    trashRetentionDays: 30,
    entries: [],
    summary: { bytes: 0, invalid: 0 },
  });
  expect(existsSync(file(".stele/baselines"))).toBe(false);
}, 15000);

it("list-restorations groups archives, applies filters before pagination and never modifies project files", async () => {
  const { cli, dir, read, write, file, expired, recent } = await trashProject();
  const restore = "migration:review --yes --json --restore-trash ";
  const first = JSON.parse(cli(restore + expired));
  const old = JSON.parse(read(first.journal));
  old.confirmedAt = new Date(Date.now() - 40 * 86400000).toISOString();
  write(first.journal, JSON.stringify(old));
  const second = JSON.parse(cli(restore + recent));
  const cmd = "migration:review --list-restorations";
  const before = () =>
    [
      dir + "active.json",
      first.journal,
      second.journal,
      dir + "history/" + expired + ".json",
      dir + "history/" + recent + ".json",
      ".stele/reports/migrations/latest/report.json",
    ].map(read);
  const original = before();
  const text = cli(cmd + " --verbose");
  expect(text).toContain("Restoration history");
  expect(text).toContain(expired);
  expect(text).toContain("database/sqlite/000001_create_products");
  const list = (more = "") => JSON.parse(cli(cmd + " --json" + more));
  const page = list(" --limit 1");
  expect(page).toMatchObject({
    total: 2,
    offset: 0,
    limit: 1,
    summary: {
      operations: 2,
      restored: 2,
      bytes: first.summary.bytes + second.summary.bytes,
      conflicts: 0,
      anomalies: 0,
    },
    entries: [
      {
        id: JSON.parse(read(second.journal)).id,
        source: "restore-trash",
        archives: [
          { id: recent, targets: ["database/sqlite/000001_create_products"] },
        ],
      },
    ],
  });
  expect(page.entries[0].archives[0]).not.toHaveProperty("status");
  expect(list(" --offset 1").entries[0].archives[0].id).toBe(expired);
  expect(list(" --offset 2").summary).toEqual(page.summary);
  expect(list(" --since 30d").total).toBe(1);
  expect(list(" --archive-id " + expired + " --since 30d").total).toBe(0);
  expect(
    list(
      " --archive-id " +
        expired +
        " --persistence database 000001_create_products",
    ).entries[0].id,
  ).toBe(old.id);
  expect(list(" 000002_nonexistent").total).toBe(0);
  expect(before()).toEqual(original);
  expect(readdirSync(file(dir + "restorations"))).toHaveLength(2);
}, 20000);

it("list-restorations verifies current locations separately from recorded outcomes and supports older journals", async () => {
  const { cli, read, file, write, dir, recent, expired } = await trashProject();
  const result = JSON.parse(
    cli("migration:review --restore-trash --all-matching --yes --json"),
  );
  const cmd = "migration:review --list-restorations --json";
  const historical = JSON.parse(cli(cmd));
  expect(historical).toMatchObject({
    total: 1,
    summary: { operations: 1, restored: 2 },
  });
  const verify = (id: string) =>
    JSON.parse(cli(cmd + " --verify --archive-id " + id)).entries[0]
      .archives[0];
  const archive = dir + "history/" + recent + ".json";
  const active = dir + "active.json";
  const original = read(archive);
  const before = read(active);
  expect(verify(recent)).toMatchObject({
    status: "available",
    verification: "sha256",
  });
  write(active, original);
  expect(verify(recent).status).toBe("active");
  write(active, before);
  write(archive, original + " ");
  expect(verify(recent).status).toBe("invalid");
  expect(JSON.parse(cli(cmd))).toEqual(historical);
  const journal = JSON.parse(read(result.journal));
  for (const entry of journal.entries) delete entry.sha256;
  write(result.journal, JSON.stringify(journal));
  write(archive, original);
  expect(verify(recent)).toMatchObject({
    status: "available",
    verification: "structural",
  });
  renameSync(file(archive), file(dir + "saved.json"));
  expect(verify(recent).status).toBe("missing");
  cli("migration:review --prune-baselines --yes");
  expect(verify(expired).status).toBe("trashed");
  expect(JSON.parse(cli(cmd + " --verify")).summary).toMatchObject({
    restored: 2,
    anomalies: 1,
  });
}, 20000);

it("list-restorations only includes activations recovered from trash when explicitly requested", async () => {
  const { cli, read, write, dir, recent, expired } = await trashProject();
  const restore =
    "migration:review --simulate --report --yes --restore-baseline ";
  const list = "migration:review --list-restorations --json";
  cli(restore + expired);
  const recovered = JSON.parse(read(dir + "active.json"));
  cli(restore + expired);
  cli("migration:review --restore-trash " + recent + " --yes");
  expect(JSON.parse(cli(list)).total).toBe(1);
  const page = JSON.parse(cli(list + " --include-baseline-restores --verify"));
  expect(page.total).toBe(2);
  expect(page.entries[1]).toMatchObject({
    id: recovered.id,
    source: "restore-baseline",
    archives: [{ id: expired, status: "available", verification: "sha256" }],
  });
  expect(page.summary.bytes).toBe(
    [expired, recent].reduce(
      (n, id) => n + Buffer.byteLength(read(dir + "history/" + id + ".json")),
      0,
    ),
  );
  delete recovered.decision.recoveredBytes;
  delete recovered.decision.recoveredSha256;
  write(dir + "history/" + recovered.id + ".json", JSON.stringify(recovered));
  const legacy = JSON.parse(
    cli(list + " --include-baseline-restores --verify --archive-id " + expired),
  );
  expect(legacy).toMatchObject({
    total: 1,
    summary: { restored: 1, unknownBytes: 1, bytes: 0 },
    entries: [
      {
        archives: [
          {
            id: expired,
            bytes: null,
            verification: "structural",
            status: "available",
          },
        ],
      },
    ],
  });
}, 20000);

it("list-restorations sanitizes damaged journals and reports conflicts in JSON and HTML even on simulation failure", async () => {
  const { cli, dir, write, read, file, expired, recent } = await trashProject();
  write(dir + "history/" + recent + ".json", "private-collision");
  const done = JSON.parse(
    cli("migration:review --restore-trash --all-matching --yes --json"),
  );
  const path = (n: number) =>
    dir + "restorations/2022-01-0" + n + "T00-00-00.000Z-abcd1234.json";
  write(path(1), "{private-raw");
  const forged = JSON.parse(read(done.journal));
  forged.id = "2022-01-02T00-00-00.000Z-abcd1234";
  forged.entries[0].targets = ["private-target"];
  write(path(2), JSON.stringify(forged));
  symlinkSync(file(done.journal), file(path(3)));
  const cmd = "migration:review --list-restorations --verify --json";
  const raw = cli(cmd);
  const page = JSON.parse(raw);
  expect(page).toMatchObject({
    total: 1,
    summary: { restored: 1, conflicts: 1, invalidJournals: 3 },
  });
  expect(raw).not.toContain("private-");
  const combined = cmd + " --simulate --report --report-dir artifacts";
  expect(JSON.parse(cli(combined))).toEqual(page);
  const report = () => JSON.parse(read("artifacts/latest/report.json"));
  expect(report().restorations).toEqual(page);
  const html = read("artifacts/latest/report.html");
  expect(html).toContain("Restoration history");
  expect(html).toContain(expired);
  expect(html).toContain("available");
  expect(html).not.toContain("private-");
  cli(combined + " --sample 1 --sample-from-app", false);
  expect(report()).toMatchObject({ status: "failed", restorations: page });
}, 20000);

it("list-restorations validates filters and cannot be combined with mutations", async () => {
  const { cli, file } = await project("base", ["database"]);
  const cmd = "migration:review --list-restorations";
  const id = "2022-01-02T00-00-00.000Z-abcd1234";
  for (const bad of [
    "migration:up --list-restorations",
    "migration:review --verify",
    "migration:review --include-baseline-restores",
    "migration:review --since 3d",
    "migration:review --archive-id " + id,
    ...[
      "--list-restorations",
      "--list-baselines",
      "--sort expires-at",
      "--empty-trash",
      "--restore-trash",
      "--prune-baselines",
      "--yes",
      "--simulate",
      "--report",
      "--since 0d",
      "--since 1m",
      "--since -1d",
      "--archive-id ../" + id,
      "--archive-id " + id + ".json",
      "--limit 0",
      "--offset -1",
      "--interactive",
      "--approve 000001_create_products",
      "--simulate --report --update-baseline",
      "--simulate --report --restore-baseline",
    ].map((f) => cmd + " " + f),
  ])
    cli(bad, false);
  expect(
    JSON.parse(cli(cmd + " --verify --include-baseline-restores --json")),
  ).toMatchObject({
    total: 0,
    entries: [],
    summary: { bytes: 0, restored: 0 },
  });
  expect(existsSync(file(".stele/baselines"))).toBe(false);
}, 15000);

const recoverJournal = "migration:review --restore-restorations";

it("restore-restorations recovers an expired journal byte for byte without touching baselines or missing archives", async () => {
  const {
    cli,
    read,
    file,
    dir,
    expired,
    sourceId,
    old,
    first,
    last,
    destination,
    receipt,
    list,
    auditFile,
  } = await trashedJournals();
  const history = dir + "history/" + expired + ".json";
  renameSync(file(history), file(history + ".unavailable"));
  const audits = dir + "restoration-recoveries/";
  const state = () => [
    read(dir + "active.json"),
    read(auditFile),
    read(".stele/reports/migrations/latest/report.json"),
    ...["history", "trash", "pruning"].flatMap((folder) =>
      readdirSync(file(dir + folder))
        .sort()
        .map((f) => read(dir + folder + "/" + f)),
    ),
  ];
  const before = state();
  const cmd =
    recoverJournal +
    " " +
    sourceId +
    " --persistence database 000001_create_products --verify";
  const preview = JSON.parse(cli(cmd + " --dry-run --json"));
  expect(preview).toMatchObject({
    operation: "restore-restorations",
    status: "dry-run",
    selection: "id",
    verify: true,
    summary: {
      total: 1,
      selected: 1,
      restored: 0,
      bytes: Buffer.byteLength(old),
    },
    entries: [
      {
        id: sourceId,
        confirmedAt: JSON.parse(old).confirmedAt,
        integrity: "verified",
        archives: [{ id: expired, status: "missing" }],
      },
    ],
  });
  expect(cli(cmd, false, "n\n")).toContain("cancelled");
  expect(cli(cmd, false, "")).toContain("cancelled");
  expect(read(destination)).toBe(old);
  expect(existsSync(file(audits))).toBe(false);
  expect(existsSync(file(first))).toBe(false);
  const done = JSON.parse(cli(cmd + " --yes --json"));
  expect(done).toMatchObject({
    status: "completed",
    scope: { engines: ["database/sqlite"], version: "000001_create_products" },
    summary: { restored: 1 },
    entries: [{ sha256: expect.stringMatching(/^[a-f0-9]{64}$/) }],
  });
  expect(done.journal.startsWith(audits)).toBe(true);
  expect(JSON.parse(read(done.journal))).toMatchObject({
    operation: "restore-restorations",
    confirmation: "yes",
    entries: done.entries,
  });
  expect(read(first)).toBe(old);
  for (const path of [destination, receipt, last, history])
    expect(existsSync(file(path))).toBe(false);
  expect(list().total).toBe(1);
  expect(
    JSON.parse(cli("migration:review --list-restorations --json")).total,
  ).toBe(2);
  expect(state()).toEqual(before);
  expect(cli(cmd + " --yes", false)).toContain("missing");
}, 20000);

it("restore-restorations combines filters and supports interactive multiple selection", async () => {
  const {
    cli,
    read,
    file,
    first,
    sourceId,
    last,
    secondId,
    trashDir,
    recent,
    expired,
    old,
  } = await trashedJournals();
  const preview = (flags: string) =>
    JSON.parse(
      cli(recoverJournal + " --all-matching --dry-run --json " + flags),
    );
  expect(preview("--since 90d").summary.selected).toBe(0);
  expect(preview("--trashed-since 10d").summary.selected).toBe(1);
  expect(
    preview("--since 110d --trashed-since 30d --archive-id " + expired).summary
      .selected,
  ).toBe(0);
  expect(preview("--archive-id " + recent + " --verify")).toMatchObject({
    summary: { selected: 1, skipped: 1 },
    entries: [
      {
        id: secondId,
        action: "restore",
        archives: [{ id: recent, status: "trashed", verification: "sha256" }],
      },
      { id: sourceId, reason: "archiveFilter" },
    ],
  });
  expect(preview("000002_other").summary.selected).toBe(0);
  expect(
    cli(recoverJournal + " " + sourceId + " --trashed-since 5d --yes", false),
  ).toContain("ageFilter");
  for (const input of ["\n", "1,1\n", "9\n", "1,2\nno\n"])
    cli(recoverJournal, false, input);
  expect(readdirSync(file(trashDir))).toHaveLength(4);
  const second = read(trashDir + secondId + ".json");
  const done = JSON.parse(
    cli(recoverJournal + " --json", true, "1," + sourceId + "\nyes\n"),
  );
  expect(done).toMatchObject({
    status: "completed",
    selection: "interactive",
    summary: { restored: 2, skipped: 0 },
  });
  expect(JSON.parse(read(done.journal)).confirmation).toBe("interactive");
  expect(read(last)).toBe(second);
  expect(read(first)).toBe(old);
  expect(readdirSync(file(trashDir))).toHaveLength(0);
  expect(cli(recoverJournal + " --all-matching --yes")).toContain("unchanged");
}, 25000);

it("restore-restorations protects collisions, invalid receipts, altered journals and unsafe links in a batch", async () => {
  const {
    cli,
    read,
    write,
    file,
    dir,
    first,
    last,
    old,
    receipt,
    trashDir,
    destination,
    sourceId,
  } = await trashedJournals();
  const cmd = recoverJournal + " --all-matching --yes --json";
  write(first, old);
  write(last, "private-conflict");
  const bad = trashDir + "2020-01-02T00-00-00.000Z-abcd1234";
  write(bad + ".receipt.json", "private-orphan");
  const conflicts = JSON.parse(cli(cmd));
  expect(conflicts).toMatchObject({
    status: "unchanged",
    summary: { duplicates: 1, conflicts: 1, invalid: 1, restored: 0 },
  });
  expect(JSON.stringify(conflicts)).not.toContain("private-");
  expect(read(first)).toBe(old);
  expect(read(last)).toBe("private-conflict");
  renameSync(file(first), file(first + ".saved"));
  symlinkSync(file(first + ".saved"), file(first));
  expect(JSON.parse(cli(cmd)).summary.conflicts).toBe(2);
  renameSync(file(first), file(first + ".link"));
  const meta = read(receipt);
  write(
    receipt,
    JSON.stringify({ ...JSON.parse(meta), kind: "stele-baseline-trash" }),
  );
  expect(cli(cmd)).toContain("invalid-receipt");
  write(receipt, meta);
  write(destination, old + " ");
  expect(cli(recoverJournal + " " + sourceId + " --yes", false)).toContain(
    "modified",
  );
  expect(existsSync(file(dir + "restoration-recoveries"))).toBe(false);
  write(destination, old);
  const done = JSON.parse(cli(cmd));
  expect(done.summary).toMatchObject({ restored: 1, conflicts: 1, invalid: 1 });
  expect(read(done.journal)).not.toContain("private-");
  expect(read(first)).toBe(old);
  expect(read(last)).toBe("private-conflict");
  expect(read(bad + ".receipt.json")).toBe("private-orphan");
}, 20000);

it("restore-restorations never follows archive or audit directory links and leaves no partial writes on failure", async () => {
  const {
    file,
    read,
    dir,
    cli,
    sourceId,
    first,
    destination,
    receipt,
    old,
    expired,
  } = await trashedJournals();
  const history = dir + "history";
  const audit = dir + "restoration-recoveries";
  const archived = history + ".saved/" + expired + ".json";
  const before = read(receipt);
  renameSync(file(history), file(history + ".saved"));
  const archiveBefore = read(archived);
  symlinkSync(file(history + ".saved"), file(history));
  symlinkSync(file(history + ".saved"), file(audit));
  const cmd = recoverJournal + " " + sourceId + " --verify --json --yes";
  cli(cmd, false);
  expect(read(receipt)).toBe(before);
  expect(read(destination)).toBe(old);
  expect(existsSync(file(first))).toBe(false);
  renameSync(file(audit), file(audit + ".saved"));
  expect(JSON.parse(cli(cmd))).toMatchObject({
    status: "completed",
    entries: [{ archives: [{ id: expired, status: "invalid" }] }],
  });
  expect(read(first)).toBe(old);
  expect(read(archived)).toBe(archiveBefore);
}, 15000);

it("restore-restorations blocks the whole batch when a receipt or destination changes during confirmation", async () => {
  const { file, read, write, dir, receipt, first, last, trashDir } =
    await trashedJournals();
  for (const change of [
    () => write(receipt, read(receipt) + " "),
    () => write(first, "concurrent"),
  ]) {
    const result = await changeDuringConfirmation(
      file("."),
      ["--restore-restorations", "--all-matching"],
      change,
    );
    expect(result).toMatchObject({
      status: "blocked",
      summary: { restored: 0 },
    });
    expect(existsSync(file(last))).toBe(false);
    expect(existsSync(file(dir + "restoration-recoveries"))).toBe(false);
    expect(readdirSync(file(trashDir))).toHaveLength(4);
  }
  expect(read(first)).toBe("concurrent");
}, 20000);

it("restore-restorations publishes reports and blocks writes after failed simulations and comparisons", async () => {
  const { cli, read, write, file, dir, first, last, trashDir, old, expired } =
    await trashedJournals();
  const cmd =
    recoverJournal +
    " --all-matching --verify --archive-id " +
    expired +
    " --yes --simulate --report --report-dir artifacts --json";
  const report = () => JSON.parse(read("artifacts/latest/report.json"));
  const preview = JSON.parse(cli(cmd + " --dry-run"));
  expect(report().restorationRecovery).toEqual(preview);
  expect(preview.summary).toMatchObject({ selected: 1, restored: 0 });
  const html = read("artifacts/latest/report.html");
  for (const value of [
    "Restore restoration journals",
    "dry-run",
    expired,
    "available",
  ])
    expect(html).toContain(value);
  cli(cmd + " --sample 1 --sample-from-app", false);
  expect(report()).toMatchObject({
    status: "failed",
    restorationRecovery: { status: "blocked" },
  });
  const active = JSON.parse(read(dir + "active.json"));
  active.simulations[0].durationMs = 0.01;
  write(dir + "active.json", JSON.stringify(active));
  cli(cmd + " --compare --strict", false);
  expect(report().restorationRecovery.status).toBe("blocked");
  expect(readdirSync(file(trashDir))).toHaveLength(4);
  expect(existsSync(file(dir + "restoration-recoveries"))).toBe(false);
  const done = JSON.parse(cli(cmd));
  expect(report().restorationRecovery).toEqual(done);
  expect(done).toMatchObject({
    status: "completed",
    simulationId: report().id,
    summary: { restored: 1 },
  });
  expect(read(first)).toBe(old);
  expect(existsSync(file(last))).toBe(false);
  expect(read(dir + "active.json")).toBe(JSON.stringify(active));
}, 25000);

it("restore-restorations rejects unsafe selections and incompatible options", async () => {
  const { cli, file } = await project("base", ["database"]);
  const id = "2022-01-02T10-30-00.000Z-abcd1234";
  for (const bad of [
    "migration:up --restore-restorations",
    ...[
      "--yes",
      "--restore-restorations",
      "--restore-trash",
      "--empty-trash",
      "--prune-baselines",
      "--prune-restorations",
      "--list-baselines",
      "--list-restorations",
      "--trash",
      "--simulate",
      "--report",
      "--keep 1",
      "--older-than 1d",
      "--force --reason cleanup",
      "--interactive",
      "--approve 000001_create_products",
      "--simulate --report --update-baseline",
      "--simulate --report --restore-baseline",
      "--persistence memory",
      "--limit 1",
      "--include-baseline-restores",
      "--since 0d",
      "--trashed-since 3m",
      "--archive-id ../" + id,
      "../" + id,
      id + ".json",
      id + " --all-matching",
      "--all-matching --all-matching",
      "--all --persistence database",
    ].map((f) => recoverJournal + " " + f),
  ])
    cli(bad, false);
  expect(
    JSON.parse(cli(recoverJournal + " --all-matching --yes --json")),
  ).toMatchObject({ status: "unchanged", summary: { total: 0, restored: 0 } });
  expect(existsSync(file(".stele/baselines"))).toBe(false);
}, 15000);

it("restore-trash recovers the original bytes by ID even after expiration without activating the archive", async () => {
  const { cli, read, file, dir, trash, expired, recent } = await trashProject();
  const current = read(dir + "active.json");
  const latest = ".stele/reports/migrations/latest/report.json";
  const report = read(latest);
  const old = read(trash + expired + ".json");
  const history = dir + "history/" + expired + ".json";
  const cmd =
    "migration:review 000001_create_products --restore-trash " +
    expired +
    " --persistence database";
  const preview = JSON.parse(cli(cmd + " --dry-run --json"));
  expect(preview).toMatchObject({
    operation: "restore-trash",
    status: "dry-run",
    summary: { selected: 1, restored: 0, bytes: Buffer.byteLength(old) },
    entries: [{ id: expired, action: "restore", integrity: "verified" }],
  });
  expect(cli(cmd, false, "n\n")).toContain("cancelled");
  expect(cli(cmd, false, "")).toContain("cancelled");
  expect(existsSync(file(history))).toBe(false);
  expect(existsSync(file(dir + "restorations"))).toBe(false);
  const done = JSON.parse(cli(cmd + " --yes --json"));
  expect(done).toMatchObject({
    status: "completed",
    scope: { engines: ["database/sqlite"], version: "000001_create_products" },
    summary: { restored: 1 },
  });
  expect(JSON.parse(read(done.journal))).toMatchObject({
    operation: "restore-trash",
    confirmation: "yes",
    selection: "id",
    entries: done.entries,
  });
  expect(read(history)).toBe(old);
  expect(readdirSync(file(trash)).sort()).toEqual([
    recent + ".json",
    recent + ".receipt.json",
  ]);
  expect(read(dir + "active.json")).toBe(current);
  expect(read(latest)).toBe(report);
  expect(
    JSON.parse(cli("migration:review --list-baselines --json")).entries,
  ).toContainEqual(
    expect.objectContaining({ id: expired, status: "available" }),
  );
  expect(cli(cmd + " --yes", false)).toContain("missing");
}, 20000);

it("restore-trash selects multiple archives interactively and treats --older-than as time in trash", async () => {
  const { cli, read, file, dir, trash, expired, recent } = await trashProject();
  const active = read(dir + "active.json");
  const cmd = "migration:review --restore-trash";
  const selected = JSON.parse(
    cli(cmd + " --all-matching --older-than 7d --dry-run --json"),
  );
  expect(selected.summary).toMatchObject({
    selected: 1,
    skipped: 1,
    restored: 0,
  });
  expect(selected.entries).toContainEqual(
    expect.objectContaining({ id: recent, reason: "ageFilter" }),
  );
  expect(
    JSON.parse(cli(cmd + " --all-matching --yes --json 000002_nonexistent"))
      .status,
  ).toBe("unchanged");
  expect(cli(cmd + " --yes 000001_create_products", false)).toContain(
    "--all-matching",
  );
  for (const selection of ["\n", "1,1\n", "9\n", "1,2\nno\n"])
    cli(cmd, false, selection);
  expect(readdirSync(file(trash))).toHaveLength(4);
  const result = JSON.parse(
    cli(cmd + " --json", true, "1," + expired + "\nyes\n"),
  );
  expect(result).toMatchObject({
    status: "completed",
    selection: "interactive",
    summary: { selected: 2, restored: 2, skipped: 0 },
  });
  expect(JSON.parse(read(result.journal)).confirmation).toBe("interactive");
  expect(readdirSync(file(trash))).toHaveLength(0);
  expect(read(dir + "active.json")).toBe(active);
  expect(cli(cmd + " --all-matching --yes")).toContain("unchanged");
}, 20000);

it("restore-trash skips duplicate, conflicting and invalid entries without overwriting or leaking their contents", async () => {
  const { cli, file, read, write, dir, trash, recent, expired } =
    await trashProject();
  const cmd = "migration:review --restore-trash --all-matching --yes --json";
  const dest = dir + "history/" + recent + ".json";
  const orphan = "2021-01-03T00-00-00.000Z-abcd1234.receipt.json";
  const original = read(trash + expired + ".json");
  write(trash + expired + ".json", original + " ");
  write(dest, read(trash + recent + ".json"));
  write(trash + orphan, "{private-receipt");
  write(trash + "notes.json", "private-notes");
  const duplicate = JSON.parse(cli(cmd));
  expect(duplicate).toMatchObject({
    status: "unchanged",
    summary: { invalid: 2, duplicates: 1, restored: 0 },
  });
  expect(duplicate.entries).toContainEqual(
    expect.objectContaining({ id: expired, integrity: "modified" }),
  );
  write(dest, "private-collision");
  write(trash + expired + ".json", original);
  const raw = cli(cmd);
  const result = JSON.parse(raw);
  expect(result.summary).toMatchObject({
    total: 3,
    invalid: 1,
    conflicts: 1,
    restored: 1,
    skipped: 2,
  });
  expect(raw + read(result.journal)).not.toContain("private-");
  expect(read(dest)).toBe("private-collision");
  expect(read(dir + "history/" + expired + ".json")).toBe(original);
  expect(read(trash + orphan)).toBe("{private-receipt");
  expect(readdirSync(file(trash))).toHaveLength(4);
  const plan = JSON.parse(
    cli("migration:review --prune-restorations --dry-run --json"),
  );
  expect(plan.entries).toMatchObject([
    { action: "keep", integrity: "unknown-target" },
  ]);
}, 15000);

it("restore-trash never creates a missing pinned active file or follows a history link", async () => {
  const { cli, read, file, write, dir, trash, expired, recent } =
    await trashProject();
  const pinned = dir + "history/" + expired + ".json";
  write(
    "stele.config.ts",
    "export default " +
      JSON.stringify({
        drivers: ["database"],
        simulation: { comparison: { baseline: pinned } },
      }),
  );
  write("other.json", "private-data");
  symlinkSync(file("other.json"), file(dir + "history/" + recent + ".json"));
  const raw = cli(
    "migration:review --restore-trash --all-matching --yes --json",
  );
  expect(JSON.parse(raw)).toMatchObject({
    status: "unchanged",
    summary: { conflicts: 2, restored: 0 },
  });
  expect(existsSync(file(pinned))).toBe(false);
  expect(read("other.json")).toBe("private-data");
  expect(raw).not.toContain("private-data");
  expect(readdirSync(file(trash))).toHaveLength(4);
}, 15000);

it("restore-trash publishes reports and blocks writes after failed simulations and comparisons", async () => {
  const { cli, read, write, file, dir, trash, expired } = await trashProject();
  const cmd =
    "migration:review --restore-trash --all-matching --simulate --report --report-dir artifacts --yes --json";
  const report = () => JSON.parse(read("artifacts/latest/report.json"));
  const preview = JSON.parse(cli(cmd + " --dry-run"));
  expect(report().trashRestore).toEqual(preview);
  expect(preview.status).toBe("dry-run");
  expect(read("artifacts/latest/report.html")).toContain(
    "Restore baseline trash",
  );
  expect(read("artifacts/latest/report.html")).toContain(expired);
  cli(cmd + " --sample 1 --sample-from-app", false);
  expect(report()).toMatchObject({
    status: "failed",
    trashRestore: { status: "blocked" },
  });
  const active = JSON.parse(read(dir + "active.json"));
  active.simulations[0].durationMs = 0.01;
  write(dir + "active.json", JSON.stringify(active));
  cli(cmd + " --compare --strict", false);
  expect(report().trashRestore.status).toBe("blocked");
  expect(readdirSync(file(trash))).toHaveLength(4);
  const done = JSON.parse(cli(cmd));
  expect(done).toEqual(report().trashRestore);
  expect(done).toMatchObject({
    status: "completed",
    simulationId: report().id,
    summary: { restored: 2 },
  });
  expect(read(dir + "active.json")).toBe(JSON.stringify(active));
  expect(readdirSync(file(trash))).toHaveLength(0);
}, 20000);

it("rejects unsafe restore-trash selections and incompatible options", async () => {
  const { cli, file } = await project("base", ["database"]);
  const cmd = "migration:review --restore-trash";
  const id = "2022-01-02T10-30-00.000Z-abcd1234";
  for (const bad of [
    "migration:up --restore-trash",
    "migration:review --all-matching",
    ...[
      "--yes",
      "--restore-trash",
      "--empty-trash",
      "--prune-baselines",
      "--list-baselines",
      "--trash",
      "--simulate",
      "--report",
      "--keep 1",
      "--older-than 0d",
      "--force --reason cleanup",
      "--interactive",
      "--approve 000001_create_products",
      "--simulate --report --update-baseline",
      "--simulate --report --restore-baseline",
      "--persistence memory",
      "--limit 1",
      "../" + id,
      id + ".json",
      id + " --all-matching",
      "--all-matching --all-matching",
      "--all --persistence database",
    ].map((flag) => cmd + " " + flag),
  ])
    cli(bad, false);
  expect(JSON.parse(cli(cmd + " --all-matching --json"))).toMatchObject({
    status: "unchanged",
    summary: { total: 0, restored: 0 },
  });
  expect(existsSync(file(".stele/baselines"))).toBe(false);
}, 15000);

// Use actual maintenance records, including legacy baseline prunes without
// an operation field. Age records by confirmation time and preserve their IDs.
async function auditProject() {
  const app = await trashedJournals();
  const { cli, dir, read, write, file, auditFile, secondId } = app;
  const json = (flags: string) =>
    JSON.parse(cli("migration:review --json " + flags));
  const recovered = json("--restore-restorations " + secondId + " --yes");
  json("--prune-restorations --yes");
  const age = (path: string, days: number) => {
    const data = JSON.parse(read(path));
    data.confirmedAt = new Date(Date.now() - days * 86400000).toISOString();
    const raw = JSON.stringify(data);
    write(path, raw);
    const base = dir + "audit-trash/" + data.id;
    return {
      path,
      id: data.id as string,
      raw,
      trash: base + ".json",
      receipt: base + ".receipt.json",
    };
  };
  const baseline = age(
    dir + "pruning/" + readdirSync(file(dir + "pruning")).sort()[0],
    140,
  );
  const journal = age(auditFile, 110);
  // The only recovery stays protected even though other operations target the same version.
  const recovery = age(recovered.journal, 160);
  const configure = (auditRetention: unknown) =>
    write(
      "stele.config.ts",
      "export default " +
        JSON.stringify({
          drivers: ["database"],
          simulation: {
            comparison: { baseline: dir + "active.json", auditRetention },
          },
        }),
    );
  const untouched = () => [
    read(dir + "active.json"),
    ...["history", "trash", "restorations", "restoration-trash"].flatMap(
      (folder) =>
        readdirSync(file(dir + folder))
          .sort()
          .map((f) => [f, read(dir + folder + "/" + f)]),
    ),
  ];
  return {
    ...app,
    json,
    baseline,
    journal,
    recovery,
    configureAudits: configure,
    untouched,
  };
}

it("list-audits normalizes maintenance sources, scopes before pagination and never modifies records", async () => {
  const { json, read, cli, baseline, journal, recovery, untouched } =
    await auditProject();
  json("--empty-trash --yes --force --reason cleanup");
  json("--empty-restorations-trash --yes --force --reason cleanup");
  const before = untouched();
  const list = "--list-audits";
  const all = json(list);
  expect(all).toMatchObject({
    kind: "audits",
    operation: "list-audits",
    status: "listed",
    trash: false,
    total: 7,
    summary: { total: 7, invalid: 0 },
  });
  expect(
    all.entries.map((e: { operation: string }) => e.operation).sort(),
  ).toEqual([
    "empty-restorations-trash",
    "empty-trash",
    "prune-baselines",
    "prune-baselines",
    "prune-restorations",
    "prune-restorations",
    "restore-restorations",
  ]);
  const filter =
    list +
    " --audit-operation prune-baselines --persistence database 000001_create_products";
  expect(json(filter + " --limit 1 --offset 1")).toMatchObject({
    total: 2,
    summary: { total: 2 },
    entries: [
      {
        id: baseline.id,
        operation: "prune-baselines",
        targets: ["database/sqlite/000001_create_products"],
      },
    ],
  });
  expect(json(filter + " --since 30d").total).toBe(1);
  expect(json(list + " 000002_other").total).toBe(0);
  expect(cli("migration:review --list-audits --verbose")).toContain(journal.id);
  for (const audit of [baseline, journal, recovery])
    expect(read(audit.path)).toBe(audit.raw);
  expect(untouched()).toEqual(before);
}, 20000);

it("prune-audits retains each operation independently and restore-audits restores the exact files to their original directories", async () => {
  const {
    json,
    cli,
    read,
    file,
    dir,
    baseline,
    journal,
    recovery,
    configureAudits,
    untouched,
  } = await auditProject();
  const before = untouched();
  const prune = "--prune-audits";
  expect(json(prune + " --dry-run").summary.trash).toBe(0);
  configureAudits({ keep: 1, engines: { sqlite: { olderThanDays: 125 } } });
  expect(json(prune + " --dry-run").summary.trash).toBe(1);
  expect(json(prune + " --keep 2 --dry-run").summary.trash).toBe(0);
  expect(
    json(
      prune +
        " --dry-run --audit-operation prune-restorations --older-than 90d",
    ).summary.trash,
  ).toBe(1);
  expect(cli("migration:review --prune-audits", false, "n\n")).toContain(
    "cancelled",
  );
  expect(existsSync(file(dir + "audit-trash"))).toBe(false);
  const done = json(prune + " --older-than 90d --yes");
  expect(done).toMatchObject({
    operation: "prune-audits",
    status: "completed",
    summary: {
      trash: 2,
      purge: 0,
      trashBytes:
        Buffer.byteLength(baseline.raw) + Buffer.byteLength(journal.raw),
    },
  });
  expect(done.journal.startsWith(dir + "audit-maintenance/")).toBe(true);
  expect(read(recovery.path)).toBe(recovery.raw);
  for (const record of [baseline, journal]) {
    expect(existsSync(file(record.path))).toBe(false);
    expect(read(record.trash)).toBe(record.raw);
    expect(JSON.parse(read(record.receipt))).toMatchObject({
      kind: "stele-audit-trash",
      id: record.id,
      sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
  }
  const list = "--list-audits --audit-operation ";
  expect(json(list + "prune-audits").total).toBe(1);
  const restore = "--restore-audits";
  expect(json(restore + " " + journal.id + " --dry-run").summary.selected).toBe(
    1,
  );
  expect(
    json(
      restore + " --all-matching --audit-operation prune-baselines --dry-run",
    ).summary.selected,
  ).toBe(1);
  const cmd = "migration:review " + restore + " --json";
  cli(cmd, false, "1,1\n");
  expect(cli(cmd, false, "\n")).toContain("0 selected · 0 restored");
  const restored = JSON.parse(
    cli(cmd, true, baseline.id + "," + journal.id + "\nyes\n"),
  );
  expect(restored).toMatchObject({
    operation: "restore-audits",
    status: "completed",
    summary: { restored: 2 },
  });
  for (const record of [baseline, journal]) {
    expect(read(record.path)).toBe(record.raw);
    expect(existsSync(file(record.receipt))).toBe(false);
  }
  expect(json("--list-audits --trash").total).toBe(0);
  expect(json(list + "restore-audits").total).toBe(1);
  expect(untouched()).toEqual(before);
}, 25000);

it("prune-audits counts only actual changes towards a target's retention minimum", async () => {
  const { json, read, write, dir, journal } = await auditProject();
  const flags = " --audit-operation prune-restorations";
  const newest = json("--list-audits" + flags).entries[0];
  const path = dir + "restoration-pruning/" + newest.id + ".json";
  const log = JSON.parse(read(path));
  // The newer operation only mentions the original target in a protected entry.
  for (const entry of log.entries)
    if (entry.action !== "keep")
      entry.targets = ["database/sqlite/000002_other"];
  write(path, JSON.stringify(log));
  const preview = json("--prune-audits --dry-run --keep 1" + flags);
  expect(preview.summary).toMatchObject({ invalid: 0, trash: 0, total: 2 });
  expect(preview.entries[1]).toMatchObject({
    id: journal.id,
    reason: "retention",
  });
}, 15000);

it("prune-audits preserves invalid UTF-8 bytes even inside an ignored JSON field", async () => {
  const { json, file, journal } = await auditProject();
  const raw = Buffer.concat([
    Buffer.from('{"note":"'),
    Buffer.from([0xff]),
    Buffer.from('",' + journal.raw.slice(1)),
  ]);
  writeFileSync(file(journal.path), raw);
  const result = json(
    "--prune-audits --audit-operation prune-restorations --yes --keep 1",
  );
  expect(result.summary).toMatchObject({ invalid: 1, trash: 0 });
  expect(readFileSync(file(journal.path))).toEqual(raw);
}, 15000);

it("prune-audits aborts when a direct SQL migration replaces ORM delegation during confirmation", async () => {
  const { file, write, cli } = await project("hexagonal", ["database", "orm"]);
  const dir = ".stele/baselines/migrations/audit-maintenance/";
  mkdirSync(file(dir), { recursive: true });
  for (const year of [2020, 2021]) {
    const id = year + "-01-01T00-00-00.000Z-abcd1234";
    write(
      dir + id + ".json",
      JSON.stringify({
        schemaVersion: 1,
        operation: "prune-audits",
        status: "completed",
        id,
        confirmedAt: year + "-01-01T00:00:00.000Z",
        confirmation: "yes",
        simulationId: null,
        forced: false,
        reason: null,
        scope: { engines: ["orm/sqlite"], version: null },
        entries: [
          {
            id: "2019-01-01T00-00-00.000Z-abcd1234",
            action: "trash",
            targets: ["orm/sqlite/000001_users"],
            bytes: 123,
            sha256: "a".repeat(64),
          },
        ],
      }),
    );
  }
  const list = () =>
    JSON.parse(
      cli("migration:review --list-audits --persistence database --json"),
    );
  expect(list().total).toBe(2);
  const result = await changeDuringConfirmation(
    file("."),
    ["--prune-audits", "--persistence", "database", "--keep", "1"],
    () => write("migrations/001_users.sql", "CREATE TABLE users (id INTEGER);"),
  );
  expect(result.status).toBe("blocked");
  expect(readdirSync(file(dir))).toHaveLength(2);
  expect(list().total).toBe(0);
}, 15000);

it("empty-audits-trash rechecks live retention, removal dates and scope even under --force", async () => {
  const {
    json,
    read,
    write,
    file,
    baseline,
    journal,
    configureAudits,
    untouched,
  } = await auditProject();
  configureAudits({ keep: 1, trashRetentionDays: 14 });
  const before = untouched();
  json("--prune-audits --yes");
  for (const [record, days] of [
    [baseline, 20],
    [journal, 3],
  ] as const) {
    const meta = JSON.parse(read(record.receipt));
    meta.movedAt = new Date(Date.now() - days * 86400000).toISOString();
    write(record.receipt, JSON.stringify(meta));
  }
  const list = "--list-audits --trash";
  expect(json(list + " --sort expires-at")).toMatchObject({
    total: 2,
    entries: [
      { id: baseline.id, purgeEligible: true, remainingDays: 0 },
      { id: journal.id, purgeEligible: false, remainingDays: 11 },
    ],
  });
  expect(json(list + " --trashed-since 7d")).toMatchObject({
    total: 1,
    entries: [{ id: journal.id }],
  });
  const restore = "--restore-audits --all-matching --dry-run";
  expect(
    json(restore + " --since 120d --trashed-since 7d").summary.selected,
  ).toBe(1);
  expect(
    json(restore + " --since 90d --trashed-since 30d").summary.selected,
  ).toBe(0);
  const empty = "--empty-audits-trash --yes";
  const force = empty + " --force --reason maintenance";
  expect(json(force + " 000002_other").summary.purge).toBe(0);
  expect(json(force + " --older-than 30d").summary.purge).toBe(0);
  expect(json(force + " --older-than 7d --dry-run").summary.purge).toBe(1);
  configureAudits({ keep: 2, trashRetentionDays: 14 });
  expect(json(force).summary.purge).toBe(0);
  configureAudits({ keep: 1, trashRetentionDays: 14 });
  const purgeBytes =
    Buffer.byteLength(baseline.raw) + Buffer.byteLength(read(baseline.receipt));
  expect(json("--prune-audits --yes")).toMatchObject({
    summary: { trash: 0, purge: 1, purgeBytes },
  });
  expect(existsSync(file(baseline.trash))).toBe(false);
  expect(existsSync(file(baseline.receipt))).toBe(false);
  expect(json(empty).summary.purge).toBe(0);
  expect(json(force + " --audit-operation prune-baselines").summary.purge).toBe(
    0,
  );
  expect(read(journal.trash)).toBe(journal.raw);
  expect(json(force)).toMatchObject({
    operation: "empty-audits-trash",
    status: "completed",
    summary: { purge: 1, trash: 0 },
  });
  expect(json(list).total).toBe(0);
  expect(json("--list-audits --audit-operation empty-audits-trash").total).toBe(
    1,
  );
  expect(untouched()).toEqual(before);
}, 25000);

it("restore-audits and empty-audits-trash protect duplicates, damaged records, orphan receipts and links", async () => {
  const { json, read, write, file, dir, baseline, journal, configureAudits } =
    await auditProject();
  configureAudits({ keep: 1 });
  const bad = "2021-01-03T00-00-00.000Z-abcd1234";
  write(dir + "pruning/" + bad + ".json", "{private-log");
  symlinkSync(
    file(journal.path),
    file(dir + "pruning/2021-01-02T00-00-00.000Z-abcd1234.json"),
  );
  const list = json("--list-audits");
  expect(list.summary.invalid).toBe(2);
  expect(
    list.entries
      .slice(-2)
      .every((e: { targets: string[] }) => !e.targets.length),
  ).toBe(true);
  expect(JSON.stringify(list)).not.toContain("private-");
  json("--prune-audits --yes");
  write(baseline.path, baseline.raw);
  write(journal.path, "private-conflict");
  const restore = "--restore-audits --all-matching --yes";
  const blocked = json(restore);
  expect(blocked).toMatchObject({
    status: "unchanged",
    summary: { restored: 0 },
  });
  expect(JSON.stringify(blocked)).not.toContain("private-");
  expect(read(journal.path)).toBe("private-conflict");
  renameSync(file(journal.path), file(journal.path + ".saved"));
  write(journal.trash, journal.raw + " ");
  const orphan =
    dir + "audit-trash/2021-01-04T00-00-00.000Z-abcd1234.receipt.json";
  write(orphan, "{private-receipt");
  expect(json(restore).summary.restored).toBe(0);
  const trash = json("--list-audits --trash");
  expect(trash.summary.invalid).toBe(3);
  expect(JSON.stringify(trash)).not.toContain("private-");
  expect(
    json("--empty-audits-trash --force --reason cleanup --yes").summary.purge,
  ).toBe(0);
  expect(read(journal.trash)).toBe(journal.raw + " ");
  expect(read(baseline.trash)).toBe(baseline.raw);
  expect(read(orphan)).toBe("{private-receipt");
  write(journal.trash, journal.raw);
  expect(
    json("--restore-audits " + journal.id + " --yes").summary.restored,
  ).toBe(1);
  expect(read(journal.path)).toBe(journal.raw);
}, 20000);

it("prune-audits, restore-audits and empty-audits-trash abort the entire batch after a concurrent edit", async () => {
  const { json, file, read, write, baseline, journal, dir, configureAudits } =
    await auditProject();
  configureAudits({ keep: 1 });
  const change = async (flags: string[], path: string) => {
    const raw = read(path);
    const result = await changeDuringConfirmation(file("."), flags, () =>
      write(path, raw + " "),
    );
    expect(result.status).toBe("blocked");
    expect(read(path)).toBe(raw + " ");
    write(path, raw);
  };
  await change(["--prune-audits"], baseline.path);
  expect(read(journal.path)).toBe(journal.raw);
  json("--prune-audits --yes");
  await change(["--restore-audits", "--all-matching"], journal.receipt);
  await change(
    ["--empty-audits-trash", "--force", "--reason", "maintenance"],
    baseline.trash,
  );
  expect(readdirSync(file(dir + "audit-maintenance"))).toHaveLength(1);
  expect(json("--list-audits --trash").total).toBe(2);
}, 25000);

it("list-audits and prune-audits publish reports and guard writes against failed simulation or report conflicts", async () => {
  const { cli, json, read, write, file, dir, baseline } = await auditProject();
  const simulation = " --simulate --report --report-dir artifacts";
  const prune = "--prune-audits --keep 1 --yes" + simulation;
  const report = () => JSON.parse(read("artifacts/latest/report.json"));
  mkdirSync(file("artifacts/latest"), { recursive: true });
  write("artifacts/latest/report.json", "unowned");
  cli("migration:review " + prune, false);
  expect(read("artifacts/latest/report.json")).toBe("unowned");
  expect(read(baseline.path)).toBe(baseline.raw);
  renameSync(file("artifacts"), file("unowned"));
  const page = json("--list-audits --limit 1" + simulation);
  expect(report().audits).toEqual(page);
  expect(read("artifacts/latest/report.html")).toContain("Migration audits");
  const preview = json(prune + " --dry-run");
  expect(report().audits).toEqual(preview);
  cli("migration:review " + prune + " --sample 1 --sample-from-app", false);
  expect(report()).toMatchObject({
    status: "failed",
    audits: { status: "blocked" },
  });
  const active = JSON.parse(read(dir + "active.json"));
  active.simulations[0].durationMs = 0.01;
  write(dir + "active.json", JSON.stringify(active));
  cli("migration:review " + prune + " --compare --strict", false);
  expect(report().audits.status).toBe("blocked");
  expect(read(baseline.path)).toBe(baseline.raw);
  const done = json(prune);
  expect(report().audits).toEqual(done);
  expect(done.summary.trash).toBe(2);
  for (const flags of [
    "--empty-audits-trash",
    "--restore-audits --all-matching",
  ]) {
    const plan = json(flags + " --dry-run" + simulation);
    expect(report().audits).toEqual(plan);
  }
  expect(read(baseline.trash)).toBe(baseline.raw);
}, 25000);

it("list-audits and audit mutations reject invalid selectors, incompatible operations and unsafe paths", async () => {
  const { cli, file, write } = await project("base", ["database"]);
  for (const flags of [
    "--audit-operation prune-baselines",
    "--list-audits --audit-operation unknown",
    "--list-audits --audit-operation __proto__",
    "--list-audits --list-restorations",
    "--list-audits --prune-audits",
    "--list-audits --trashed-since 1d",
    "--list-audits --sort expires-at",
    "--list-audits --limit 0",
    "--prune-audits --keep 0",
    "--prune-audits --empty-trash",
    "--restore-audits --yes",
    "--restore-audits ../bad",
    "--restore-audits --restore-restorations",
    "--empty-audits-trash --force",
    "--empty-audits-trash --older-than 0d",
    "--empty-audits-trash --empty-restorations-trash",
  ])
    cli("migration:review " + flags, false);
  expect(JSON.parse(cli("migration:review --list-audits --json")).total).toBe(
    0,
  );
  for (const auditRetention of [
    { keep: 0 },
    { olderThanDays: -1 },
    { trashRetentionDays: "30d" },
    { engines: { fake: { keep: 2 } } },
    { engines: { sqlite: { trashRetentionDays: 1 } } },
  ]) {
    write(
      "stele.config.ts",
      "export default " +
        JSON.stringify({
          drivers: ["database"],
          simulation: { comparison: { auditRetention } },
        }),
    );
    cli("migration:review --prune-audits --yes", false);
  }
  expect(existsSync(file(".stele/baselines"))).toBe(false);
}, 15000);

// One live record to move and one expired receipt to purge per family.
// Generate all files through the CLI so the original SHA-256 checks still apply.
async function automationProject() {
  const app = await auditProject();
  const {
    dir,
    cli,
    json,
    file,
    read,
    write,
    expired,
    recent,
    secondId,
    baseline,
    journal,
  } = app;
  const active = dir + "active.json";
  const comparison = {
    baseline: active,
    retention: { keep: 1, olderThanDays: 60, trashRetentionDays: 7 },
    restorationRetention: {
      keep: 1,
      olderThanDays: 75,
      trashRetentionDays: 14,
    },
    auditRetention: { keep: 1, olderThanDays: 90, trashRetentionDays: 21 },
  };
  const configureCleanup = (
    options: { autoCleanup?: unknown; cleanupSchedule?: unknown } = {},
  ) =>
    write(
      "stele.config.ts",
      "export default " +
        JSON.stringify({
          drivers: ["database"],
          simulation: { comparison: { ...comparison, ...options } },
        }),
    );
  configureCleanup();
  // Create a second live restoration without changing the active baseline.
  const live =
    dir + "restorations/" + readdirSync(file(dir + "restorations"))[0];
  const old = JSON.parse(read(live));
  old.confirmedAt = new Date(Date.now() - 115 * 86400000).toISOString();
  write(live, JSON.stringify(old));
  cli("migration:review --prune-baselines --yes");
  json("--restore-trash " + expired + " --yes");
  json("--prune-audits --audit-operation prune-baselines --yes");
  const families = [
    {
      name: "baselines",
      source: dir + "history/" + expired + ".json",
      folder: "trash",
      move: expired,
      purge: recent,
    },
    {
      name: "restorations",
      source: live,
      folder: "restoration-trash",
      move: old.id as string,
      purge: secondId as string,
    },
    {
      name: "audits",
      source: journal.path,
      folder: "audit-trash",
      move: journal.id,
      purge: baseline.id,
    },
  ].map((item) => {
    const root = dir + item.folder + "/";
    const receipt = root + item.purge + ".receipt.json";
    const meta = JSON.parse(read(receipt));
    meta.movedAt = new Date(Date.now() - 30 * 86400000).toISOString();
    write(receipt, JSON.stringify(meta));
    const trashed = root + item.purge + ".json";
    const target = root + item.move + ".json";
    const receiptBytes = Buffer.byteLength(read(receipt));
    return {
      ...item,
      receipt,
      trashed,
      target,
      trashBytes: Buffer.byteLength(read(item.source)),
      receiptBytes,
      purgeBytes: Buffer.byteLength(read(trashed)) + receiptBytes,
    };
  });
  const state = () =>
    Object.fromEntries(
      readdirSync(file(dir), { recursive: true, encoding: "utf8" })
        .sort()
        .filter((f) => f.endsWith(".json"))
        .map((f) => [dir + f, read(dir + f)]),
    );
  const previews = () =>
    families.map(({ name }) => {
      cli(
        "migration:review --prune-" +
          name +
          " --simulate --report --report-dir expected --dry-run",
      );
      const report = JSON.parse(read("expected/latest/report.json"));
      return name === "audits" ? report.audits : report.pruning;
    });
  return { ...app, active, configureCleanup, families, state, previews };
}

it("automation fixture previews one move and one permanent removal per independent retention policy", async () => {
  const { families, active, read, state, previews } = await automationProject();
  const before = state();
  const plans = previews();
  for (const [index, family] of families.entries()) {
    const plan = plans[index];
    expect(plan).toMatchObject({
      status: "dry-run",
      scope: { engines: ["database/sqlite"] },
      summary: {
        trash: 1,
        purge: 1,
        trashBytes: family.trashBytes,
        // The standalone baseline summary predates receipt accounting.
        purgeBytes:
          family.purgeBytes -
          (family.name === "baselines" ? family.receiptBytes : 0),
      },
    });
    expect(plan.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: family.move, action: "trash" }),
        expect.objectContaining({ id: family.purge, action: "purge" }),
      ]),
    );
  }
  expect(plans[0].activeId).toBe(JSON.parse(read(active)).id);
  expect(state()).toEqual(before);
}, 25000);

it("cleanup automation previews the same plans as individual commands and counts all receipt bytes", async () => {
  const { json, cli, state, families, previews } = await automationProject();
  const before = state();
  const plans = previews();
  const preview = json("--cleanup --purge-expired --dry-run");
  expect(preview).toMatchObject({
    schemaVersion: 1,
    kind: "cleanup",
    operation: "cleanup",
    trigger: "command",
    status: "dry-run",
    purgeExpired: true,
    simulationId: null,
    summary: {
      total: plans.reduce((n, p) => n + p.summary.total, 0),
      protected: plans.reduce((n, p) => n + p.summary.protected, 0),
      invalid: 0,
      trash: 3,
      purge: 3,
      trashBytes: families.reduce((n, f) => n + f.trashBytes, 0),
      purgeBytes: families.reduce((n, f) => n + f.purgeBytes, 0),
    },
  });
  for (const [index, { name }] of families.entries()) {
    expect(preview[name].summary).toEqual(plans[index].summary);
    expect(preview[name].entries).toEqual(plans[index].entries);
  }
  const alias = JSON.parse(
    cli("migration:cleanup --dry-run --json --purge-expired"),
  );
  expect(alias).toEqual(preview);
  expect(json("--cleanup 000002_other --yes").summary).toMatchObject({
    trash: 0,
    purge: 0,
  });
  expect(state()).toEqual(before);
}, 25000);

it("cleanup automation confirms once, moves without purging by default and safely repeats each explicit mode", async () => {
  const { json, cli, state, read, file, families, active } =
    await automationProject();
  const before = state();
  const cmd = "migration:review --cleanup --json";
  expect(cli(cmd, false, "no\n")).toContain("cancelled");
  expect(state()).toEqual(before);
  const count = () => json("--list-audits").total;
  const initial = count();
  const moved = JSON.parse(cli(cmd, true, "yes\n"));
  expect(moved).toMatchObject({
    trigger: "command",
    status: "completed",
    purgeExpired: false,
    summary: { trash: 3, purge: 0 },
  });
  for (const f of families) {
    expect(moved[f.name].entries).toContainEqual(
      expect.objectContaining({
        id: f.purge,
        reason: "purgeDisabled",
        action: "keep",
      }),
    );
    expect(JSON.parse(read(moved[f.name].journal)).confirmation).toBe(
      "interactive",
    );
    expect(existsSync(file(f.source))).toBe(false);
    expect(read(f.target)).toBe(before[f.source]);
    expect(read(f.trashed)).toBe(before[f.trashed]);
    expect(read(f.receipt)).toBe(before[f.receipt]);
  }
  // Three new audit records, minus the live audit moved to trash.
  expect(json("--list-audits")).toMatchObject({
    total: initial + 2,
    summary: { invalid: 0 },
  });
  const afterMoves = state();
  expect(json("--cleanup --yes").status).toBe("unchanged");
  expect(state()).toEqual(afterMoves);
  const purge = "migration:cleanup --purge-expired --yes --json";
  expect(JSON.parse(cli(purge))).toMatchObject({
    status: "completed",
    summary: { trash: 0, purge: 3 },
  });
  for (const f of families) {
    expect(existsSync(file(f.trashed))).toBe(false);
    expect(existsSync(file(f.receipt))).toBe(false);
    expect(read(f.target)).toBe(before[f.source]);
  }
  expect(json("--list-audits")).toMatchObject({
    total: initial + 5,
    summary: { invalid: 0 },
  });
  const afterPurge = state();
  expect(JSON.parse(cli(purge)).status).toBe("unchanged");
  expect(state()).toEqual(afterPurge);
  expect(read(active)).toBe(before[active]);
}, 25000);

it("cleanup automation rejects all three changes when an input changes or a family is blocked", async () => {
  const { cli, state, file, write, read, active, baseline } =
    await automationProject();
  const before = state();
  const raw = read(baseline.receipt);
  const blocked = await changeDuringConfirmation(
    file("."),
    ["--cleanup", "--purge-expired"],
    () => {
      write(baseline.receipt, raw + " ");
    },
  );
  expect(blocked.status).toBe("blocked");
  expect(state()).toEqual({ ...before, [baseline.receipt]: raw + " " });
  write(baseline.receipt, raw);
  const command =
    "migration:cleanup --yes --purge-expired --simulate --report --report-dir artifacts";
  mkdirSync(file("artifacts/latest"), { recursive: true });
  write("artifacts/latest/report.json", "unowned");
  cli(command, false);
  expect(state()).toEqual(before);
  renameSync(file("artifacts"), file("unowned"));
  write(active, "{private-broken");
  cli(command, false);
  const report = JSON.parse(read("artifacts/latest/report.json"));
  expect(report.cleanup).toMatchObject({
    status: "blocked",
    trigger: "command",
  });
  expect(JSON.stringify(report.cleanup)).not.toContain("private-broken");
  expect(state()).toEqual({ ...before, [active]: "{private-broken" });
}, 25000);

it("cleanup automation after successful reports is opt-in and guards dry runs, comparisons and failed simulations", async () => {
  const { cli, state, configureCleanup, read, write, active } =
    await automationProject();
  const cmd = "migration:review --simulate --report --report-dir artifacts";
  const report = () => JSON.parse(read("artifacts/latest/report.json"));
  const before = state();
  cli(cmd);
  expect(report()).not.toHaveProperty("cleanup");
  configureCleanup({ autoCleanup: { afterReport: false, purgeExpired: true } });
  cli(cmd);
  expect(report()).not.toHaveProperty("cleanup");
  configureCleanup({ autoCleanup: { afterReport: true } });
  cli(cmd + " --no-cleanup");
  expect(report()).not.toHaveProperty("cleanup");
  cli(cmd + " --dry-run");
  expect(report().cleanup).toMatchObject({
    trigger: "report",
    simulationId: report().id,
    status: "dry-run",
    purgeExpired: false,
    summary: { trash: 3, purge: 0 },
  });
  expect(read("artifacts/latest/report.html")).toContain("Migration cleanup");
  cli(cmd + " --sample 1 --sample-from-app", false);
  expect(report()).toMatchObject({
    status: "failed",
    cleanup: { status: "blocked" },
  });
  const baseline = JSON.parse(read(active));
  baseline.simulations[0].durationMs = 0.01;
  write(active, JSON.stringify(baseline));
  for (const trigger of ["report", "command"]) {
    const flags = trigger === "command" ? " --cleanup --yes" : "";
    cli(cmd + " --compare --strict" + flags, false);
    expect(report()).toMatchObject({
      status: "failed",
      comparison: { strict: true, blocked: true },
      cleanup: { trigger, status: "blocked" },
    });
  }
  write(active, before[active]);
  expect(state()).toEqual(before);
  cli(cmd);
  expect(report().cleanup).toMatchObject({
    status: "completed",
    trigger: "report",
    summary: { trash: 3, purge: 0 },
  });
  configureCleanup({ autoCleanup: { afterReport: true, purgeExpired: true } });
  cli(cmd);
  expect(report().cleanup).toMatchObject({
    status: "completed",
    trigger: "report",
    summary: { trash: 0, purge: 3 },
  });
  const after = state();
  cli(cmd);
  expect(report().cleanup.status).toBe("unchanged");
  expect(state()).toEqual(after);
  expect(read(active)).toBe(before[active]);
}, 25000);

it("cleanup automation never piggybacks on a list, a mutation, a baseline activation or an approval", async () => {
  const { cli, state, configureCleanup, read, write } =
    await automationProject();
  configureCleanup({ autoCleanup: { afterReport: true, purgeExpired: true } });
  const cmd = "migration:review --simulate --report --report-dir artifacts";
  const report = () => JSON.parse(read("artifacts/latest/report.json"));
  const before = state();
  for (const flags of [
    "--list-audits",
    "--list-baselines",
    "--prune-restorations --dry-run",
    "--update-baseline --dry-run --yes",
  ]) {
    cli(cmd + " " + flags);
    expect(report()).not.toHaveProperty("cleanup");
  }
  cli(cmd + " --cleanup --dry-run");
  expect(report().cleanup.trigger).toBe("command");
  const src = "src/entities/Product.ts";
  write(src, read(src).replace("name: string;", "title: string;"));
  cli("migration:generate rename");
  const path = "migrations/sqlite/versions/000002_rename.json";
  const plan = JSON.parse(read(path));
  plan.up.sql = ['ALTER TABLE "products" RENAME COLUMN "name" TO "title";'];
  plan.down.sql = ['ALTER TABLE "products" RENAME COLUMN "title" TO "name";'];
  write(path, JSON.stringify(plan));
  cli(cmd + " 000002_rename --approve");
  expect(report()).not.toHaveProperty("cleanup");
  expect(state()).toEqual(before);
}, 25000);

it("cleanup automation limits the report to drivers that actually ran a simulation", async () => {
  const { cli, read } = await project("base", ["database", "mongodb"]);
  cli("res Article --register --persistence database");
  const cmd = "migration:cleanup --dry-run --json ";
  const offline = JSON.parse(cli(cmd + "--all --all-dialects"));
  expect(offline.scope.engines).toContain("mongodb/mongodb");
  const scoped = JSON.parse(cli(cmd + "--persistence database"));
  expect(scoped.scope.engines).toEqual(["database/sqlite"]);
  const cleanup = JSON.parse(
    cli(cmd + "--all --simulate --report --report-dir artifacts"),
  );
  const report = JSON.parse(read("artifacts/latest/report.json"));
  expect(report.cleanup).toEqual(cleanup);
  expect(report.simulations).toHaveLength(1);
  for (const plan of [
    cleanup,
    cleanup.baselines,
    cleanup.restorations,
    cleanup.audits,
  ])
    expect(plan.scope.engines).toEqual(["database/sqlite"]);
}, 15000);

it("cleanup automation rejects destructive overrides, ambiguous command combinations and invalid settings", async () => {
  const { cli, file, write } = await project("base", ["database"]);
  for (const bad of [
    "migration:up --cleanup",
    "migration:review --purge-expired",
    ...[
      "--simulate --report --no-cleanup",
      "--keep 1",
      "--older-than 7d",
      "--force --reason cleanup",
      "--list-audits",
      "--restore-trash",
      "--prune-restorations",
      "--empty-trash",
      "--simulate",
      "--report",
      "--simulate --report --update-baseline",
      "--approve 000001_create_products",
    ].map((flags) => "migration:review --cleanup " + flags),
  ])
    cli(bad, false);
  for (const autoCleanup of [
    true,
    { purgeExpired: true },
    { afterReport: "true" },
    { afterReport: true, purgeExpired: 1 },
    { afterReport: true, force: true },
  ]) {
    write(
      "stele.config.ts",
      "export default " +
        JSON.stringify({
          drivers: ["database"],
          simulation: { comparison: { autoCleanup } },
        }),
    );
    expect(cli("migration:cleanup --yes", false)).toContain(
      "Invalid comparison settings",
    );
  }
  const memory = await project();
  expect(memory.cli("migration:cleanup --yes", false)).toContain(
    "Select a configured persistence driver",
  );
  expect(existsSync(file(".stele/baselines"))).toBe(false);
}, 15000);

const schedule = "migration:schedule --json";
const scheduleStore = ".stele/scheduler/cleanup.sqlite";

type CleanupFixture = Awaited<ReturnType<typeof automationProject>>;

// A killed CLI cannot run a catch/finally block or roll files back in memory.
// Trigger on a real mutation or commit, independently of process timing.
function interruptCleanup(
  app: CleanupFixture,
  command: string,
  at: "first move" | "before commit" | "after commit" = "first move",
) {
  const sources = app.families.map((f) => f.source);
  app.write(
    "interrupt.ts",
    `import { Database } from "bun:sqlite";
     import { existsSync } from "node:fs";
     import { Project } from ${JSON.stringify(join(root, "stele-migrations/src/project.ts"))};
     const sources = ${JSON.stringify(sources)};
     const at = ${JSON.stringify(at)};
     const stop = () => process.kill(process.pid, "SIGKILL");
     const removed = source => !existsSync(source);
     if (at === "first move") {
       const original = Project.prototype.path;
       Project.prototype.path = function(file) {
         if (sources.some(removed)) stop();
         return original.call(this, file);
       };
     } else {
       const original = Database.prototype.run;
       Database.prototype.run = function(sql, ...args) {
         const commits = /\\bCOMMIT\\b/i.test(sql) && sources.every(removed);
         if (commits && at === "before commit") stop();
         const result = original.call(this, sql, ...args);
         if (commits && at === "after commit") stop();
         return result;
       };
     }`,
  );
  const child = spawnSync(
    "bun",
    [
      "--preload",
      app.file("interrupt.ts"),
      join(root, "core/bin/stele.ts"),
      ...command.split(" "),
    ],
    {
      cwd: app.file("."),
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        TMPDIR: app.parent,
      },
      encoding: "utf8",
      timeout: 10000,
    },
  );
  expect(child.signal, child.stderr + child.stdout).toBe("SIGKILL");
  expect(sources.filter((s) => !existsSync(app.file(s)))).toHaveLength(
    at === "first move" ? 1 : sources.length,
  );
  expect(existsSync(app.file(app.dir + ".cleanup"))).toBe(true);
  return app.state();
}

// Preserve the exact receipts and journal IDs already published before
// SIGKILL. Only the original sources and explicitly selected purges may go.
function expectResumedFiles(
  app: CleanupFixture,
  before: Record<string, string>,
  interrupted: Record<string, string>,
  cleanup: Record<string, { journal: string }>,
  purge: boolean,
) {
  const expected = { ...before };
  for (const f of app.families) {
    const receipt = f.target.replace(/\.json$/, ".receipt.json");
    const journal = cleanup[f.name].journal;
    expect(interrupted[f.target]).toBe(before[f.source]);
    expect(JSON.parse(interrupted[receipt]).id).toBe(f.move);
    expect(JSON.parse(interrupted[journal]).status).toBe("completed");
    expected[f.target] = before[f.source];
    expected[receipt] = interrupted[receipt];
    expected[journal] = interrupted[journal];
    delete expected[f.source];
    if (purge) {
      delete expected[f.trashed];
      delete expected[f.receipt];
    }
  }
  const publicFiles = (files: Record<string, string>) =>
    Object.fromEntries(
      Object.entries(files).filter(
        ([path]) => !path.startsWith(app.dir + ".cleanup/"),
      ),
    );
  expect(publicFiles(app.state())).toEqual(publicFiles(expected));
}

it("cleanup idempotency rejects invalid keys and operations outside cleanup", async () => {
  const { cli, file } = await project("base", ["database"]);
  for (const flags of [
    "--idempotency-key",
    "--idempotency-key=",
    "--idempotency-key ../outside",
    "--idempotency-key a/b",
    "--idempotency-key _invalid",
    "--idempotency-key " + "x".repeat(129),
    "--idempotency-key a --idempotency-key b",
  ])
    cli("migration:cleanup --yes " + flags, false);
  for (const command of [
    "migration:status",
    "migration:schedule --once",
    "migration:review --prune-restorations --yes",
    "migration:review --simulate --report",
    "migration:review --simulate --report --no-cleanup",
  ])
    cli(command + " --idempotency-key a", false);
  expect(existsSync(file(".stele/baselines"))).toBe(false);
  expect(existsSync(file(".stele/reports"))).toBe(false);
}, 15000);

it("cleanup idempotency replays the original command across aliases and rejects changes of scope or purge policy", async () => {
  const { cli, state, read } = await automationProject();
  const flags = " --yes --json --idempotency-key " + "A._-" + "7".repeat(124);
  const command = "migration:cleanup" + flags;
  const before = state();
  expect(JSON.parse(cli(command + " --dry-run")).status).toBe("dry-run");
  expect(state()).toEqual(before);
  const first = JSON.parse(cli(command));
  expect(first).toMatchObject({
    status: "completed",
    trigger: "command",
    summary: { trash: 3, purge: 0 },
  });
  const after = state();
  const latest = ".stele/reports/migrations/latest/report.json";
  const originalReport = read(latest);
  for (const extra of [
    " --purge-expired",
    " --all-dialects",
    " 000002_other",
    " --simulate --report",
  ]) {
    cli(command + extra, false);
    expect(state()).toEqual(after);
    expect(read(latest)).toBe(originalReport);
  }
  const second =
    "migration:review --cleanup --purge-expired --yes --json --idempotency-key B";
  const purged = JSON.parse(cli(second));
  expect(purged.summary).toMatchObject({ trash: 0, purge: 3 });
  const final = state();
  for (const retry of [command, "migration:review --cleanup" + flags])
    expect(JSON.parse(cli(retry))).toEqual({ ...first, recovery: "replayed" });
  expect(JSON.parse(cli(second))).toEqual({ ...purged, recovery: "replayed" });
  expect(state()).toEqual(final);
}, 25000);

it("cleanup idempotency keeps a completed no-op even if a restored archive later becomes eligible", async () => {
  const { cli, state, families, json } = await automationProject();
  const command = "migration:cleanup --yes --json";
  cli(command);
  const keyed = command + " --idempotency-key once";
  const first = JSON.parse(cli(keyed));
  expect(first).toMatchObject({
    status: "unchanged",
    summary: { trash: 0, purge: 0 },
  });
  json("--restore-trash " + families[0].move + " --yes");
  expect(json("--cleanup --dry-run").summary.trash).toBeGreaterThan(0);
  const restored = state();
  expect(JSON.parse(cli(keyed))).toEqual({ ...first, recovery: "replayed" });
  expect(state()).toEqual(restored);
}, 25000);

it("cleanup idempotency resumes the same unkeyed command once and leaves the next invocation independent", async () => {
  const app = await automationProject();
  const { cli, state } = app;
  const command = "migration:cleanup --yes --json";
  const before = state();
  const interrupted = interruptCleanup(app, command);
  expect(JSON.parse(cli(command + " --dry-run"))).toMatchObject({
    recovery: "pending",
    trigger: "command",
    summary: { trash: 3, purge: 0 },
  });
  cli(command + " --purge-expired", false);
  expect(
    cli(
      "migration:review --restore-trash " + app.families[0].purge + " --yes",
      false,
    ),
  ).toMatch(/pending|recover/i);
  expect(state()).toEqual(interrupted);
  const result = JSON.parse(cli(command));
  expect(result).toMatchObject({
    status: "completed",
    recovery: "resumed",
    trigger: "command",
    summary: { trash: 3, purge: 0 },
  });
  expectResumedFiles(app, before, interrupted, result, false);
  const final = state();
  expect(JSON.parse(cli(command))).toMatchObject({
    status: "unchanged",
    summary: { trash: 0, purge: 0 },
  });
  expect(state()).toEqual(final);
}, 25000);

it("cleanup idempotency resumes the interrupted SQLite slot after conflicts without duplicating receipts or journals", async () => {
  const app = await automationProject();
  const { cli, configureCleanup, families, state, active, write, json, file } =
    app;
  const cleanupSchedule = { everyMinutes: 60, purgeExpired: true };
  configureCleanup({ cleanupSchedule });
  const before = state();
  const audits = json("--list-audits").total;
  const preview = JSON.parse(cli(schedule + " --dry-run")).cleanup;
  const once = schedule + " --once";
  const interrupted = interruptCleanup(app, once);
  for (const option of ["--status", "--dry-run"]) {
    expect(JSON.parse(cli(schedule + " " + option))).toMatchObject({
      recovery: "pending",
      lastRun: null,
      cleanup: { recovery: "pending", summary: preview.summary },
    });
    expect(state()).toEqual(interrupted);
  }

  // A file that was already published and a still-pending source must both
  // retain their exact bytes. Never finish another family on a conflict.
  const remaining = families.find((f) => existsSync(file(f.source)))!;
  for (const path of [remaining.target, remaining.source, active]) {
    write(path, interrupted[path] + " ");
    const changed = state();
    cli(once, false);
    expect(state()).toEqual(changed);
    write(path, interrupted[path]);
  }
  configureCleanup({
    cleanupSchedule: { ...cleanupSchedule, purgeExpired: false },
  });
  cli(once, false);
  expect(state()).toEqual(interrupted);
  configureCleanup({ cleanupSchedule });
  const resumed = JSON.parse(cli(once));
  expect(resumed).toMatchObject({
    status: "completed",
    recovery: "resumed",
    lastRun: { status: "completed", trash: 3, purge: 3 },
    cleanup: {
      recovery: "resumed",
      trigger: "schedule",
      summary: preview.summary,
    },
  });
  expectResumedFiles(app, before, interrupted, resumed.cleanup, true);
  for (const f of families)
    expect(resumed.cleanup[f.name].entries).toEqual(preview[f.name].entries);
  expect(json("--list-audits")).toMatchObject({
    total: audits + 2,
    summary: { invalid: 0 },
  });
  const final = state();
  expect(JSON.parse(cli(once))).toMatchObject({
    status: "waiting",
    lastRun: resumed.lastRun,
  });
  expect(state()).toEqual(final);
}, 30000);

it.each(["before commit", "after commit"] as const)(
  "cleanup idempotency records the original SQLite slot exactly once after SIGKILL %s",
  async (at) => {
    const app = await automationProject();
    const { cli, configureCleanup, state } = app;
    configureCleanup({ cleanupSchedule: { everyMinutes: 60 } });
    const before = state();
    const once = schedule + " --once";
    const stopped = interruptCleanup(app, once, at);
    const status = JSON.parse(cli(schedule + " --status"));
    expect(state()).toEqual(stopped);
    const retry = JSON.parse(cli(once));
    if (at === "before commit") {
      expect(status).toMatchObject({ recovery: "pending", lastRun: null });
      expect(retry).toMatchObject({
        status: "completed",
        recovery: "resumed",
        lastRun: { scheduledAt: status.nextRunAt },
      });
      expectResumedFiles(app, before, stopped, retry.cleanup, false);
    } else {
      expect(status.status).toBe("waiting");
      expect(retry).toEqual(status);
      expect(retry).not.toHaveProperty("cleanup");
    }
    expect(retry.lastRun).toMatchObject({
      status: "completed",
      trash: 3,
      purge: 0,
    });
    const final = state();
    expect(JSON.parse(cli(once))).toMatchObject({
      status: "waiting",
      lastRun: retry.lastRun,
    });
    expect(state()).toEqual(final);
  },
  25000,
);

it("cleanup idempotency resumes and replays after-report cleanup without running another simulation", async () => {
  const app = await automationProject();
  const { configureCleanup, state, file, read, write, run, cli } = app;
  configureCleanup({ autoCleanup: { afterReport: true } });
  const simulate =
    "migration:review --simulate --report --report-dir artifacts";
  cli(simulate + " --no-cleanup");
  const previous = JSON.parse(read("artifacts/latest/report.json")).id;
  const before = state();
  const command = simulate + " --idempotency-key release.1";
  const interrupted = interruptCleanup(app, command);
  const report = read("artifacts/latest/report.json");
  const html = read("artifacts/latest/report.html");
  const { id, cleanup } = JSON.parse(report);
  expect(cleanup).toMatchObject({
    status: "completed",
    trigger: "report",
    simulationId: id,
    summary: { trash: 3, purge: 0 },
  });
  expect(cli(simulate + " --no-cleanup", false)).toMatch(/pending|recover/i);
  expect(read("artifacts/latest/report.json")).toBe(report);
  expect(read("artifacts/latest/report.html")).toBe(html);
  expect(state()).toEqual(interrupted);
  write(
    "no-simulation.ts",
    `import { MigrationReport } from ${JSON.stringify(join(root, "stele-migrations/src/migration-report.ts"))};
     MigrationReport.prototype.capture = function() { process.exit(91); };`,
  );
  const retry = (cmd: string, success = true) =>
    run(
      [
        "--preload",
        file("no-simulation.ts"),
        join(root, "core/bin/stele.ts"),
        ...cmd.split(" "),
      ],
      success,
    );
  for (const phase of ["resumed", "replayed"]) {
    const result = retry(command);
    expect(result).toContain("Cleanup recovery · " + phase);
    expect(result).toContain("Archive · artifacts/" + id);
    expect(readdirSync(file("artifacts")).sort()).toEqual(
      [previous, id, "latest"].sort(),
    );
    for (const folder of [id, "latest"]) {
      expect(read("artifacts/" + folder + "/report.json")).toBe(report);
      expect(read("artifacts/" + folder + "/report.html")).toBe(html);
    }
    expectResumedFiles(app, before, interrupted, cleanup, false);
  }
  const after = state();
  retry(command.replace("artifacts", "other"), false);
  retry(command.replace("migration:review", "migration:cleanup --yes"), false);
  expect(existsSync(file("other"))).toBe(false);
  cli(simulate + " --no-cleanup");
  const newer = read("artifacts/latest/report.json");
  expect(JSON.parse(newer).id).not.toBe(id);
  expect(retry(command)).toContain("Archive · artifacts/" + id);
  expect(read("artifacts/latest/report.json")).toBe(newer);
  expect(state()).toEqual(after);
}, 30000);

it("cleanup schedule is opt-in and keeps command and report purge options independent", async () => {
  const { cli, configureCleanup, state, read, file, families } =
    await automationProject();
  const status = () => JSON.parse(cli(schedule + " --status"));
  const before = state();
  const autoCleanup = { afterReport: true, purgeExpired: true };
  configureCleanup({ autoCleanup });
  expect(status()).toMatchObject({ kind: "schedule", status: "disabled" });
  for (const flags of ["--once", "--dry-run"])
    expect(JSON.parse(cli(schedule + " " + flags)).status).toBe("disabled");
  configureCleanup({ autoCleanup, cleanupSchedule: { everyMinutes: 60 } });
  expect(status()).toMatchObject({
    kind: "schedule",
    status: "due",
    due: true,
    lastRun: null,
    purgeExpired: false,
    scope: { engines: ["database/sqlite"], version: null },
  });
  const preview = () => JSON.parse(cli(schedule + " --dry-run"));
  expect(preview()).toMatchObject({
    status: "dry-run",
    cleanup: {
      trigger: "schedule",
      status: "dry-run",
      summary: { trash: 3, purge: 0 },
    },
  });
  expect(status().lastRun).toBeNull();
  expect(existsSync(file(scheduleStore))).toBe(false);
  expect(state()).toEqual(before);
  const once = () => JSON.parse(cli(schedule + " --once"));
  expect(once()).toMatchObject({
    status: "completed",
    cleanup: { trigger: "schedule", summary: { trash: 3, purge: 0 } },
  });
  for (const f of families) {
    expect(read(f.target)).toBe(before[f.source]);
    expect(read(f.trashed)).toBe(before[f.trashed]);
    expect(read(f.receipt)).toBe(before[f.receipt]);
  }
  const after = state();
  expect(existsSync(file(scheduleStore))).toBe(true);
  const waiting = status();
  expect(waiting).toMatchObject({
    status: "waiting",
    due: false,
    lastRun: { status: "completed", trash: 3, purge: 0 },
  });
  expect(Date.parse(waiting.lastRun.scheduledAt)).toBeLessThanOrEqual(
    Date.parse(waiting.lastRun.completedAt),
  );
  expect(Date.parse(waiting.nextRunAt)).toBeGreaterThan(Date.now());
  expect(preview()).toMatchObject({
    status: "dry-run",
    cleanup: { status: "dry-run", summary: { trash: 0, purge: 0 } },
  });
  // Enabling purging changes the plan but must not reopen this time slot.
  configureCleanup({
    cleanupSchedule: { everyMinutes: 60, purgeExpired: true },
  });
  expect(preview().cleanup.summary).toMatchObject({ trash: 0, purge: 3 });
  const skipped = once();
  expect(skipped.status).toBe("waiting");
  expect(skipped.lastRun).toEqual(waiting.lastRun);
  expect(skipped).not.toHaveProperty("cleanup");
  expect(state()).toEqual(after);
  expect(
    JSON.parse(cli("migration:cleanup --yes --purge-expired --json")),
  ).toMatchObject({
    trigger: "command",
    summary: { trash: 0, purge: 3 },
  });
  expect(status().lastRun).toEqual(waiting.lastRun);
}, 25000);

// Separate processes exercise the real CLI lock and signal handling.
async function scheduleProcess(
  cwd: string,
  {
    signal,
    exitCode = 0,
  }: { signal?: "SIGINT" | "SIGTERM"; exitCode?: number } = {},
) {
  const child = spawn(
    "bun",
    [
      join(root, "core/bin/stele.ts"),
      "migration:schedule",
      "--json",
      ...(signal ? [] : ["--once"]),
    ],
    {
      cwd,
      env: { PATH: process.env.PATH, HOME: process.env.HOME },
      timeout: 10000,
      killSignal: "SIGKILL",
    },
  );
  let stdout = "";
  let stderr = "";
  let stopped = false;
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      if (signal && !stopped && stdout.includes("\n")) {
        stopped = child.kill(signal);
      }
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.stdin.end();
  });
  expect(code, stderr + stdout).toBe(exitCode);
  if (signal) expect(stopped).toBe(true);
  return JSON.parse(stdout);
}

it("cleanup schedule lets only one concurrent worker move and purge all three histories", async () => {
  const { file, configureCleanup, state, json, families, active, read } =
    await automationProject();
  configureCleanup({
    cleanupSchedule: { everyMinutes: 60, purgeExpired: true },
  });
  const before = state();
  const audits = json("--list-audits").total;
  const results = await Promise.all([
    scheduleProcess(file(".")),
    scheduleProcess(file(".")),
  ]);
  expect(results.map((r) => r.status)).toContain("completed");
  const other = results.find((r) => r.status !== "completed");
  expect(["busy", "waiting"]).toContain(other?.status);
  expect(other).not.toHaveProperty("cleanup");
  const successful = results.find((r) => r.status === "completed");
  expect(successful.cleanup).toMatchObject({
    trigger: "schedule",
    purgeExpired: true,
    status: "completed",
    summary: { trash: 3, purge: 3 },
  });
  for (const f of families) {
    expect(existsSync(file(f.source))).toBe(false);
    expect(read(f.target)).toBe(before[f.source]);
    expect(existsSync(file(f.trashed))).toBe(false);
    expect(existsSync(file(f.receipt))).toBe(false);
  }
  expect(read(active)).toBe(before[active]);
  expect(json("--list-audits")).toMatchObject({
    total: audits + 2,
    summary: { invalid: 0 },
  });
}, 25000);

it("cleanup schedule shares its project lock with manual and after-report cleanup", async () => {
  const { Database } = await import("bun:sqlite");
  const { cli, configureCleanup, state, file } = await automationProject();
  configureCleanup({
    autoCleanup: { afterReport: true },
    cleanupSchedule: { everyMinutes: 60 },
  });
  const before = state();
  // Open the project's scheduler database without consuming the due slot.
  cli("migration:cleanup 000002_other --yes");
  const db = new Database(file(scheduleStore), { readwrite: true });
  try {
    db.run("BEGIN IMMEDIATE");
    const busy = JSON.parse(cli(schedule + " --once"));
    expect(busy.status).toBe("busy");
    expect(busy).not.toHaveProperty("cleanup");
    for (const command of [
      "migration:cleanup --yes",
      "migration:review --simulate --report",
    ])
      expect(cli(command, false)).toContain("Another cleanup is running");
    expect(state()).toEqual(before);
  } finally {
    db.close();
  }
  expect(JSON.parse(cli(schedule + " --once"))).toMatchObject({
    status: "completed",
    cleanup: { summary: { trash: 3, purge: 0 } },
  });
}, 25000);

it("cleanup schedule retries a blocked slot and records an unchanged run only once", async () => {
  const { cli, configureCleanup, state, file, active, write } =
    await automationProject();
  configureCleanup({ cleanupSchedule: { everyMinutes: 60 } });
  const before = state();
  write(active, "{private-broken");
  const blocked = await scheduleProcess(file("."), { exitCode: 1 });
  expect(blocked).toMatchObject({
    status: "blocked",
    cleanup: { trigger: "schedule", status: "blocked" },
  });
  expect(JSON.stringify(blocked)).not.toContain("private-broken");
  expect(JSON.parse(cli(schedule + " --status"))).toMatchObject({
    due: true,
    lastRun: null,
  });
  expect(state()).toEqual({ ...before, [active]: "{private-broken" });
  write(active, before[active]);
  cli("migration:cleanup --yes");
  const next = JSON.parse(cli(schedule + " --once"));
  expect(next).toMatchObject({
    status: "unchanged",
    cleanup: { trigger: "schedule", status: "unchanged" },
  });
  const skipped = JSON.parse(cli(schedule + " --once"));
  expect(skipped).toMatchObject({
    status: "waiting",
    lastRun: { status: "unchanged", trash: 0, purge: 0 },
  });
  expect(skipped).not.toHaveProperty("cleanup");
}, 25000);

it("cleanup schedule honors the configured UTC time, persistence and SQL dialects offline", async () => {
  const { cli, file, write } = await project("base", ["database", "mongodb"]);
  const configure = (persistence: string, allDialects = false) => {
    const cleanupSchedule = { dailyAtUtc: "03:15", persistence, allDialects };
    write(
      "stele.config.ts",
      "export default " +
        JSON.stringify({
          drivers: ["database", "mongodb"],
          simulation: { comparison: { cleanupSchedule } },
        }),
    );
    return JSON.parse(cli(schedule + " --status"));
  };
  const all = configure("all", true);
  expect(all.nextRunAt).toMatch(/T03:15:00\.000Z$/);
  expect(all.scope.engines.sort()).toEqual([
    "database/mysql",
    "database/postgres",
    "database/sqlite",
    "mongodb/mongodb",
  ]);
  expect(configure("database").scope.engines).toEqual(["database/sqlite"]);
  expect(configure("mongodb").scope.engines).toEqual(["mongodb/mongodb"]);
  expect(
    JSON.parse(cli(schedule + " --dry-run")).cleanup.scope.engines,
  ).toEqual(["mongodb/mongodb"]);
  expect(existsSync(file(scheduleStore))).toBe(false);
}, 15000);

it("cleanup schedule stops cleanly on SIGTERM and SIGINT after its first JSON event", async () => {
  const { configureCleanup, file, state } = await automationProject();
  configureCleanup({ cleanupSchedule: { everyMinutes: 60 } });
  const first = await scheduleProcess(file("."), { signal: "SIGTERM" });
  expect(first).toMatchObject({
    status: "completed",
    cleanup: { trigger: "schedule", summary: { trash: 3, purge: 0 } },
  });
  const after = state();
  const resumed = await scheduleProcess(file("."), { signal: "SIGINT" });
  expect(resumed.status).toBe("waiting");
  expect(resumed).not.toHaveProperty("cleanup");
  expect(state()).toEqual(after);
}, 30000);

it("cleanup schedule stays disabled in memory and rejects invalid intervals, times and overrides", async () => {
  const memory = await project();
  memory.write(
    "stele.config.ts",
    "export default { persistence: 'memory', simulation: { comparison: { cleanupSchedule: { everyMinutes: 1 } } } }",
  );
  for (const flag of ["--status", "--once", "--dry-run"])
    expect(JSON.parse(memory.cli(schedule + " " + flag)).status).toBe(
      "disabled",
    );
  expect(existsSync(memory.file(scheduleStore))).toBe(false);
  const { cli, file, write } = await project("base", ["database"]);
  for (const flags of [
    "--status --once",
    "--status --dry-run",
    "--once --dry-run",
    "--purge-expired",
    "--persistence database",
    "--force",
  ])
    cli(schedule + " " + flags, false);
  for (const cleanupSchedule of [
    true,
    {},
    { everyMinutes: 3, dailyAtUtc: "03:15" },
    { everyMinutes: 0 },
    { everyMinutes: 1.5 },
    { everyMinutes: 525601 },
    { dailyAtUtc: "3:15" },
    { dailyAtUtc: "24:00" },
    { dailyAtUtc: "09:60" },
    { everyMinutes: 60, persistence: "memory" },
    { everyMinutes: 60, persistence: "mongodb", allDialects: true },
    { everyMinutes: 60, purgeExpired: "true" },
    { everyMinutes: 60, allDialects: 1 },
    { everyMinutes: 60, force: true },
  ]) {
    write(
      "stele.config.ts",
      "export default " +
        JSON.stringify({
          drivers: ["database"],
          simulation: { comparison: { cleanupSchedule } },
        }),
    );
    expect(cli(schedule + " --status", false)).toContain(
      "Invalid simulation.comparison.cleanupSchedule",
    );
  }
  expect(existsSync(file(scheduleStore))).toBe(false);
}, 15000);

const emptyJournals = "migration:review --empty-restorations-trash";

it("empty-restorations-trash only deletes confirmed journal pairs and leaves live history and other audits untouched", async () => {
  const {
    cli,
    read,
    file,
    dir,
    trashDir,
    sourceId,
    secondId,
    receipt,
    destination,
    audit,
    auditFile,
    movedAt,
    old,
  } = await trashedJournals();
  const bytes = Buffer.byteLength(old) + Buffer.byteLength(read(receipt));
  const preview = JSON.parse(cli(emptyJournals + " --dry-run --json --yes"));
  expect(preview).toMatchObject({
    operation: "empty-restorations-trash",
    status: "dry-run",
    forced: false,
    reason: null,
    retention: { trashRetentionDays: 14 },
    summary: {
      total: 2,
      trash: 0,
      purge: 1,
      purgeBytes: bytes,
      protected: 1,
      protectedBy: { gracePeriod: 1 },
    },
  });
  expect(preview.entries).toContainEqual(
    expect.objectContaining({
      id: sourceId,
      location: "restoration-trash",
      integrity: "verified",
      action: "purge",
      bytes,
      confirmedAt: JSON.parse(old).confirmedAt,
      trashedAt: movedAt[0],
    }),
  );
  const cancelled = cli(emptyJournals, false, "n\n");
  expect(cancelled).toContain("cancelled");
  expect(cancelled).toContain("No restoration journals changed.");
  expect(cli(emptyJournals, false, "")).toContain("cancelled");
  expect(readdirSync(file(audit))).toHaveLength(1);
  expect(readdirSync(file(trashDir))).toHaveLength(4);
  // Recover the other journal so a normal prune would move it again.
  cli("migration:review --restore-restorations " + secondId + " --yes");
  expect(
    JSON.parse(cli("migration:review --prune-restorations --dry-run --json"))
      .summary.trash,
  ).toBe(1);
  const state = () => [
    read(dir + "active.json"),
    read(auditFile),
    read(".stele/reports/migrations/latest/report.json"),
    ...[
      "restorations",
      "restoration-recoveries",
      "history",
      "trash",
      "pruning",
    ].flatMap((folder) =>
      readdirSync(file(dir + folder))
        .sort()
        .map((f) => [f, read(dir + folder + "/" + f)]),
    ),
  ];
  const before = state();
  const done = JSON.parse(cli(emptyJournals + " --json", true, "yes\n"));
  expect(done).toMatchObject({
    status: "completed",
    summary: { total: 1, trash: 0, purge: 1, purgeBytes: bytes },
    entries: [{ id: sourceId, action: "purge" }],
  });
  expect(done.journal.startsWith(audit)).toBe(true);
  expect(JSON.parse(read(done.journal))).toMatchObject({
    operation: "empty-restorations-trash",
    confirmation: "interactive",
    status: "completed",
    entries: done.entries,
  });
  expect(existsSync(file(destination))).toBe(false);
  expect(existsSync(file(receipt))).toBe(false);
  expect(readdirSync(file(trashDir))).toHaveLength(0);
  expect(cli(emptyJournals + " --yes")).toContain("unchanged");
  expect(readdirSync(file(audit))).toHaveLength(2);
  expect(state()).toEqual(before);
}, 20000);

it("empty-restorations-trash --force only bypasses the grace period, respecting removal dates, scope and engine retention", async () => {
  const { cli, read, file, trashDir, configureRetention } =
    await trashedJournals();
  const cmd = emptyJournals + " --force --reason maintenance --yes --json";
  const preview = (flags: string) =>
    JSON.parse(cli(cmd + " --dry-run " + flags));
  expect(preview("--older-than 30d").summary.purge).toBe(0);
  expect(preview("--older-than 7d").summary).toMatchObject({
    purge: 1,
    protectedBy: { ageFilter: 1 },
  });
  expect(preview("000002_other").summary).toMatchObject({
    purge: 0,
    protectedBy: { outOfScope: 2 },
  });
  configureRetention({ keep: 1, engines: { sqlite: { keep: 2 } } });
  expect(JSON.parse(cli(cmd)).summary).toMatchObject({
    purge: 0,
    protectedBy: { retention: 2 },
  });
  configureRetention({ keep: 1, engines: { sqlite: { olderThanDays: 110 } } });
  expect(preview("--older-than 1d").summary).toMatchObject({
    purge: 1,
    protectedBy: { retention: 1 },
  });
  expect(readdirSync(file(trashDir))).toHaveLength(4);
  configureRetention({ keep: 1 });
  const done = JSON.parse(
    cli(cmd + " --persistence database 000001_create_products"),
  );
  expect(done).toMatchObject({
    operation: "empty-restorations-trash",
    status: "completed",
    forced: true,
    reason: "maintenance",
    scope: { engines: ["database/sqlite"], version: "000001_create_products" },
    summary: { total: 2, trash: 0, purge: 2, protected: 0 },
  });
  expect(JSON.parse(read(done.journal))).toMatchObject({
    confirmation: "yes",
    forced: true,
    reason: "maintenance",
  });
  expect(readdirSync(file(trashDir))).toHaveLength(0);
}, 20000);

it("empty-restorations-trash falls back to ORM only for SQL dialects without a direct database catalog", async () => {
  const { cli } = await project("hexagonal", ["database", "orm"]);
  cli("res Article --register --persistence database");
  const engines = (scope: string) =>
    JSON.parse(cli(emptyJournals + " --all-dialects --dry-run --json " + scope))
      .scope.engines;
  const database = engines("--persistence database");
  expect(database).toEqual(
    expect.arrayContaining(["database/sqlite", "orm/postgres", "orm/mysql"]),
  );
  expect(database).not.toContain("orm/sqlite");
  expect(engines("--all")).toContain("orm/sqlite");
}, 15000);

it("empty-restorations-trash rechecks the ORM configuration used for the selected scope", async () => {
  const { file, read, write, trashDir, audit } = await trashedJournals();
  write(
    "stele.config.ts",
    read("stele.config.ts").replace('["database"]', '["database","orm"]'),
  );
  const config = "stele-orm.config.ts";
  write(
    config,
    'export default {entities: [], dialect: "sqlite", directory: "./db/versions"};',
  );
  const logs = readdirSync(file(audit));
  const result = await changeDuringConfirmation(
    file("."),
    ["--empty-restorations-trash", "--all"],
    () => {
      write(config, read(config).replace("sqlite", "mysql"));
    },
  );
  expect(result).toMatchObject({
    operation: "empty-restorations-trash",
    status: "blocked",
  });
  expect(readdirSync(file(trashDir))).toHaveLength(4);
  expect(readdirSync(file(audit))).toEqual(logs);
}, 15000);

it("empty-restorations-trash never purges duplicates, unverified journals, unsafe files or unrelated data", async () => {
  const {
    cli,
    read,
    write,
    file,
    trashDir,
    first,
    old,
    destination,
    receipt,
    secondId,
  } = await trashedJournals();
  const cmd = emptyJournals + " --force --reason cleanup --yes --json";
  const preview = () => JSON.parse(cli(cmd + " --dry-run")).entries;
  write(first, old);
  expect(preview()).toContainEqual(
    expect.objectContaining({ action: "keep", integrity: "duplicate" }),
  );
  renameSync(file(first), file(first + ".saved"));
  const meta = read(receipt);
  renameSync(file(receipt), file(receipt + ".saved"));
  expect(preview()).toContainEqual(
    expect.objectContaining({ action: "keep", integrity: "missing-receipt" }),
  );
  write(
    receipt,
    JSON.stringify({ ...JSON.parse(meta), kind: "stele-baseline-trash" }),
  );
  expect(preview()).toContainEqual(
    expect.objectContaining({ action: "keep", integrity: "invalid-receipt" }),
  );
  write(receipt, meta);
  write(destination, old + " ");
  const orphan = trashDir + "2021-01-03T00-00-00.000Z-abcd1234.receipt.json";
  const unsafe = trashDir + "2021-01-04T00-00-00.000Z-abcd1234.json";
  write(orphan, "{private-orphan");
  write(trashDir + "notes.json", "private-notes");
  symlinkSync(file(first + ".saved"), file(unsafe));
  const raw = cli(cmd);
  const done = JSON.parse(raw);
  expect(done.summary).toMatchObject({
    total: 4,
    purge: 1,
    protected: 3,
    protectedBy: { invalid: 3 },
  });
  expect(
    done.entries.map((entry: { integrity: string }) => entry.integrity).sort(),
  ).toEqual(["invalid-journal", "modified", "orphan-receipt", "verified"]);
  expect(done.entries).toContainEqual(
    expect.objectContaining({
      integrity: "modified",
      bytes: Buffer.byteLength(old + " ") + Buffer.byteLength(meta),
    }),
  );
  expect(raw + read(done.journal)).not.toContain("private-");
  expect(existsSync(file(trashDir + secondId + ".json"))).toBe(false);
  expect(read(orphan)).toBe("{private-orphan");
  expect(read(trashDir + "notes.json")).toBe("private-notes");
  expect(read(unsafe)).toBe(old);
  expect(read(destination)).toBe(old + " ");
  expect(read(receipt)).toBe(meta);
}, 20000);

it("empty-restorations-trash blocks the entire purge if any input changes during confirmation", async () => {
  const { file, read, write, dir, destination, receipt, trashDir, audit } =
    await trashedJournals();
  const logs = readdirSync(file(audit));
  const live =
    dir + "restorations/" + readdirSync(file(dir + "restorations"))[0];
  for (const path of [receipt, destination, live, "stele.config.ts"]) {
    const original = read(path);
    const result = await changeDuringConfirmation(
      file("."),
      ["--empty-restorations-trash", "--force", "--reason", "maintenance"],
      () => {
        write(path, original + " ");
      },
    );
    expect(result).toMatchObject({
      operation: "empty-restorations-trash",
      status: "blocked",
    });
    expect(readdirSync(file(trashDir))).toHaveLength(4);
    expect(readdirSync(file(audit))).toEqual(logs);
    expect(read(path)).toBe(original + " ");
    write(path, original);
  }
}, 20000);

it("empty-restorations-trash publishes HTML and JSON and blocks a forced purge on simulation or comparison failure", async () => {
  const { cli, read, write, file, dir, trashDir, sourceId, audit } =
    await trashedJournals();
  const cmd =
    emptyJournals +
    " --simulate --report --report-dir artifacts --force --reason <cleanup> --yes --json";
  const report = () => JSON.parse(read("artifacts/latest/report.json"));
  // An unowned report destination fails after planning. No purge or audit
  // may escape the failed report transaction.
  mkdirSync(file("artifacts/latest"), { recursive: true });
  write("artifacts/latest/report.json", "unrelated");
  cli(cmd, false);
  expect(read("artifacts/latest/report.json")).toBe("unrelated");
  expect(readdirSync(file(trashDir))).toHaveLength(4);
  expect(readdirSync(file(audit))).toHaveLength(1);
  renameSync(file("artifacts"), file("artifacts.saved"));
  const preview = JSON.parse(cli(cmd + " --dry-run"));
  expect(preview).toMatchObject({
    operation: "empty-restorations-trash",
    status: "dry-run",
    summary: { purge: 2 },
  });
  expect(report().pruning).toEqual(preview);
  const html = read("artifacts/latest/report.html");
  for (const field of ["Empty restoration trash", "&lt;cleanup&gt;", sourceId])
    expect(html).toContain(field);
  expect(html).not.toContain("<cleanup>");
  cli(cmd + " 000002_nonexistent", false);
  expect(report().pruning.status).toBe("blocked");
  cli(cmd + " --sample 1 --sample-from-app", false);
  expect(report()).toMatchObject({
    status: "failed",
    pruning: { status: "blocked" },
  });
  const active = JSON.parse(read(dir + "active.json"));
  active.simulations[0].durationMs = 0.01;
  write(dir + "active.json", JSON.stringify(active));
  cli(cmd + " --compare --strict", false);
  expect(report().pruning.status).toBe("blocked");
  expect(readdirSync(file(trashDir))).toHaveLength(4);
  expect(readdirSync(file(audit))).toHaveLength(1);
  const done = JSON.parse(cli(cmd));
  expect(report().pruning).toEqual(done);
  expect(done).toMatchObject({
    status: "completed",
    simulationId: report().id,
    summary: { purge: 2 },
  });
  expect(read(done.journal)).toContain(report().id);
  expect(readdirSync(file(trashDir))).toHaveLength(0);
  expect(read(dir + "active.json")).toBe(JSON.stringify(active));
}, 20000);

it("empty-restorations-trash rejects unsafe combinations and leaves an absent trash directory absent", async () => {
  const { cli, file } = await project("base", ["database"]);
  for (const bad of [
    "migration:up --empty-restorations-trash",
    ...[
      "--empty-restorations-trash",
      "--empty-trash",
      "--all-matching",
      "--verify",
      "--since 7d",
      "--trashed-since 7d",
      "--prune-restorations",
      "--prune-baselines",
      "--restore-restorations",
      "--restore-trash",
      "--list-restorations",
      "--list-baselines",
      "--trash",
      "--simulate",
      "--report",
      "--keep 1",
      "--older-than 0d",
      "--older-than 1m",
      "--force",
      "--force --reason https://example.com",
      "--interactive",
      "--approve 000001_create_products",
      "--simulate --report --update-baseline",
      "--simulate --report --restore-baseline",
      "--persistence memory",
      "--limit 1",
      "--all --persistence database",
    ].map((flag) => emptyJournals + " " + flag),
  ])
    cli(bad, false);
  expect(JSON.parse(cli(emptyJournals + " --json"))).toMatchObject({
    status: "unchanged",
    summary: { total: 0, purge: 0, purgeBytes: 0 },
  });
  expect(existsSync(file(".stele/baselines"))).toBe(false);
}, 15000);

it("empties baseline trash only after confirmation without pruning eligible live history", async () => {
  const { cli, read, file, write, dir, trash, expired, recent } =
    await trashProject();
  const empty = "migration:review --empty-trash";
  // Leave an eligible live archive that a regular prune would move.
  const active = dir + "active.json";
  const history = dir + "history/" + JSON.parse(read(active)).id + ".json";
  const old = ageDecision(read(history), 100);
  write(history, old);
  cli("migration:review --simulate --report --update-baseline --yes");
  expect(cli("migration:review --prune-baselines --dry-run")).toContain(
    "1 to trash",
  );
  const before = read(active);
  const latest = ".stele/reports/migrations/latest/report.json";
  const lastReport = read(latest);
  const archive = trash + expired + ".json";
  const receipt = trash + expired + ".receipt.json";
  const bytes =
    Buffer.byteLength(read(archive)) + Buffer.byteLength(read(receipt));
  const logs = () => readdirSync(file(dir + "pruning"));
  const initial = logs();
  const preview = JSON.parse(cli(empty + " --dry-run --json --yes"));
  expect(preview).toMatchObject({
    operation: "empty-trash",
    status: "dry-run",
    forced: false,
    reason: null,
    summary: {
      total: 2,
      trash: 0,
      purge: 1,
      purgeBytes: bytes,
      protected: 1,
      protectedBy: { gracePeriod: 1 },
    },
  });
  expect(preview.entries).toHaveLength(2);
  expect(preview.entries).toContainEqual(
    expect.objectContaining({
      id: expired,
      location: "trash",
      action: "purge",
      integrity: "verified",
      bytes,
    }),
  );
  expect(cli(empty, false, "n\n")).toContain("cancelled");
  expect(cli(empty, false, "")).toContain("cancelled");
  expect(logs()).toEqual(initial);
  expect(readdirSync(file(trash))).toHaveLength(4);
  const done = JSON.parse(cli(empty + " --json", true, "yes\n"));
  expect(done).toMatchObject({ status: "completed", summary: preview.summary });
  expect(JSON.parse(read(done.journal))).toMatchObject({
    operation: "empty-trash",
    confirmation: "interactive",
    status: "completed",
    summary: preview.summary,
  });
  expect(existsSync(file(archive))).toBe(false);
  expect(existsSync(file(receipt))).toBe(false);
  expect(readdirSync(file(trash)).sort()).toEqual([
    recent + ".json",
    recent + ".receipt.json",
  ]);
  expect(cli(empty + " --yes")).toContain("unchanged");
  expect(logs().length).toBe(initial.length + 1);
  expect(read(history)).toBe(old);
  expect(read(active)).toBe(before);
  expect(read(latest)).toBe(lastReport);
}, 20000);

async function changeDuringConfirmation(
  cwd: string,
  flags: string[],
  change: () => void,
) {
  const child = spawn(
    "bun",
    [join(root, "core/bin/stele.ts"), "migration:review", ...flags, "--json"],
    {
      cwd,
      env: { PATH: process.env.PATH, HOME: process.env.HOME },
      timeout: 10000,
    },
  );
  let confirmation = false;
  let stdout = "";
  let stderr = "";
  const status = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
      if (!confirmation && stderr.includes("[y/N]")) {
        confirmation = true;
        change();
        child.stdin.end("yes\n");
      }
    });
  });
  expect(confirmation).toBe(true);
  expect(status).toBe(1);
  expect(stderr).toContain("changed during review");
  return JSON.parse(stdout);
}

it("blocks the complete restore-trash batch if a destination appears during confirmation", async () => {
  const { file, read, write, dir, trash, expired, recent } =
    await trashProject();
  const history = dir + "history/";
  const current = read(dir + "active.json");
  const result = await changeDuringConfirmation(
    file("."),
    ["--restore-trash", "--all-matching"],
    () => {
      write(history + expired + ".json", "new file");
    },
  );
  expect(result).toMatchObject({
    operation: "restore-trash",
    status: "blocked",
    summary: { restored: 0 },
  });
  expect(read(history + expired + ".json")).toBe("new file");
  expect(existsSync(file(history + recent + ".json"))).toBe(false);
  expect(read(dir + "active.json")).toBe(current);
  expect(existsSync(file(dir + "restorations"))).toBe(false);
  expect(readdirSync(file(trash))).toHaveLength(4);
}, 15000);

it("rechecks every receipt before empty-trash deletes any file after confirmation", async () => {
  const { file, read, write, dir, trash, expired } = await trashProject();
  const receipt = trash + expired + ".receipt.json";
  const logs = readdirSync(file(dir + "pruning"));
  const result = await changeDuringConfirmation(
    file("."),
    ["--empty-trash", "--force", "--reason", "maintenance"],
    () => {
      write(receipt, read(receipt) + " ");
    },
  );
  expect(result).toMatchObject({ operation: "empty-trash", status: "blocked" });
  expect(readdirSync(file(trash))).toHaveLength(4);
  expect(readdirSync(file(dir + "pruning"))).toEqual(logs);
}, 15000);

it("limits empty-trash --force to the grace period and filters by time in trash", async () => {
  const { cli, read, write, file, dir, trash, expired, recent, configure } =
    await trashProject();
  const empty =
    "migration:review --empty-trash --force --reason maintenance --json --yes";
  const preview = (flags = "") => JSON.parse(cli(empty + " --dry-run" + flags));
  expect(preview(" --older-than 30d").summary.purge).toBe(0);
  expect(preview(" --older-than 7d").summary).toMatchObject({
    purge: 1,
    protectedBy: { ageFilter: 1 },
  });
  expect(preview(" 000002_nonexistent").summary).toMatchObject({
    purge: 0,
    protectedBy: { outOfScope: 2 },
  });
  configure(3);
  expect(JSON.parse(cli(empty + " --older-than 1d")).summary).toMatchObject({
    purge: 0,
    protectedBy: { retention: 2 },
  });
  configure(1);
  const active = dir + "active.json";
  const current = read(active);
  const data = JSON.parse(current);
  data.simulations[0].sourceReportId = expired;
  data.decision.operation = "restore";
  data.decision.restoredFromId = recent;
  write(active, JSON.stringify(data));
  expect(JSON.parse(cli(empty)).summary).toMatchObject({
    purge: 0,
    protectedBy: { active: 1, restored: 1 },
  });
  write(active, "{broken");
  expect(cli(empty, false)).toContain("blocked");
  write(active, current);
  expect(readdirSync(file(trash))).toHaveLength(4);
  const done = JSON.parse(
    cli(empty + " 000001_create_products --persistence database"),
  );
  expect(done).toMatchObject({
    operation: "empty-trash",
    forced: true,
    reason: "maintenance",
    status: "completed",
    scope: { engines: ["database/sqlite"], version: "000001_create_products" },
    summary: { purge: 2, protected: 0 },
  });
  expect(JSON.parse(read(done.journal))).toMatchObject({
    confirmation: "yes",
    forced: true,
    reason: "maintenance",
  });
  expect(readdirSync(file(trash))).toHaveLength(0);
  expect(read(active)).toBe(current);
}, 20000);

it("preserves invalid empty-trash entries, reports integrity and leaves unrelated files alone", async () => {
  const { cli, read, file, write, trash, expired, recent } =
    await trashProject();
  const orphan = "2021-01-03T00-00-00.000Z-abcd1234.receipt.json";
  write(trash + orphan, "{private-orphan");
  write(trash + expired + ".json", read(trash + expired + ".json") + " ");
  write(trash + "notes.json", "private-notes");
  const raw = cli(
    "migration:review --empty-trash --force --reason cleanup --yes --json",
  );
  const result = JSON.parse(raw);
  expect(result.summary).toMatchObject({
    total: 3,
    purge: 1,
    protected: 2,
    protectedBy: { invalid: 2 },
  });
  expect(
    result.entries
      .map((entry: { integrity: string }) => entry.integrity)
      .sort(),
  ).toEqual(["modified", "orphan-receipt", "verified"]);
  expect(raw + read(result.journal)).not.toContain("private-");
  expect(existsSync(file(trash + recent + ".json"))).toBe(false);
  expect(read(trash + orphan)).toBe("{private-orphan");
  expect(read(trash + "notes.json")).toBe("private-notes");
  expect(read(trash + expired + ".json").endsWith(" ")).toBe(true);
}, 15000);

it("reports empty-trash outcomes and blocks forced purges when a simulation or comparison fails", async () => {
  const { cli, read, write, file, trash, dir, expired } = await trashProject();
  const command =
    "migration:review --simulate --report --empty-trash --report-dir artifacts --force --reason <cleanup> --yes --json";
  const report = () => JSON.parse(read("artifacts/latest/report.json"));
  const html = () => read("artifacts/latest/report.html");
  const preview = JSON.parse(cli(command + " --dry-run"));
  expect(preview).toMatchObject({
    operation: "empty-trash",
    status: "dry-run",
    summary: { purge: 2 },
  });
  expect(report().pruning).toEqual(preview);
  expect(html()).toContain("Empty baseline trash");
  expect(html()).toContain("&lt;cleanup&gt;");
  expect(html()).toContain(expired);
  expect(html()).not.toContain("<cleanup>");
  cli(command + " --sample 1 --sample-from-app", false);
  expect(report()).toMatchObject({
    status: "failed",
    pruning: { status: "blocked" },
  });
  const active = JSON.parse(read(dir + "active.json"));
  active.simulations[0].durationMs = 0.01;
  write(dir + "active.json", JSON.stringify(active));
  cli(command + " --compare --strict", false);
  expect(report().pruning.status).toBe("blocked");
  expect(readdirSync(file(trash))).toHaveLength(4);
  const result = JSON.parse(
    cli(command + " --compare " + trash + expired + ".json"),
  );
  expect(report().pruning).toEqual(result);
  expect(result).toMatchObject({
    status: "completed",
    simulationId: report().id,
    summary: { purge: 1, protectedBy: { active: 1 } },
  });
  expect(read(result.journal)).toContain(report().id);
  expect(existsSync(file(trash + expired + ".json"))).toBe(true);
}, 20000);

it.each([
  "--cleanup --yes",
  "--no-cleanup",
  "--empty-trash --yes",
  "--empty-restorations-trash --yes",
  "--list-audits",
  "--prune-audits --yes",
  "--restore-trash --all-matching --yes",
  "--restore-restorations --all-matching --yes",
  "--list-restorations",
  "--list-restorations --trash",
  "--prune-restorations --yes",
])(
  "prevents %s reports from overwriting the configured active baseline",
  async (flags) => {
    const { cli, read, write } = await project("base", ["database"]);
    cli("res Product --register");
    const simulate =
      "migration:review --simulate --report --report-dir artifacts";
    cli(simulate);
    const baseline = "artifacts/latest/report.json";
    const before = read(baseline);
    write(
      "stele.config.ts",
      "export default " +
        JSON.stringify({
          drivers: ["database"],
          simulation: {
            comparison: { baseline, autoCleanup: { afterReport: true } },
          },
        }),
    );
    expect(cli(simulate + " " + flags, false)).toContain("active baseline");
    expect(read(baseline)).toBe(before);
  },
  15000,
);

it("rejects unsafe empty-trash combinations and keeps an absent trash directory absent", async () => {
  const { cli, file } = await project("base", ["database"]);
  const cmd = "migration:review --empty-trash";
  for (const bad of [
    "migration:up --empty-trash",
    ...[
      "--empty-trash",
      "--prune-baselines",
      "--list-baselines",
      "--trash",
      "--simulate",
      "--report",
      "--keep 1",
      "--older-than 0d",
      "--older-than 2m",
      "--force",
      "--force --reason https://example.com",
      "--interactive",
      "--approve 000001_create_products",
      "--simulate --report --update-baseline",
      "--simulate --report --restore-baseline",
      "--persistence memory",
      "--limit 1",
      "--all --persistence database",
    ].map((flag) => cmd + " " + flag),
  ])
    cli(bad, false);
  expect(JSON.parse(cli(cmd + " --json"))).toMatchObject({
    status: "unchanged",
    summary: { total: 0, purge: 0, purgeBytes: 0 },
  });
  expect(existsSync(file(".stele/baselines"))).toBe(false);
}, 15000);

it("prunes baseline history only after confirmation and purges verified trash on a later pass", async () => {
  const { cli, read, write, file } = await project("base", ["database"]);
  cli("res Product --register");
  const dir = ".stele/baselines/migrations/";
  const update = "migration:review --simulate --report --update-baseline --yes";
  const prune = "migration:review --prune-baselines --keep 1 --older-than 90d";
  cli(update);
  const current = dir + "current.json";
  const first = JSON.parse(read(current));
  const history = dir + "history/" + first.id + ".json";
  const trash = dir + "trash/" + first.id + ".json";
  const receipt = dir + "trash/" + first.id + ".receipt.json";
  const old = ageDecision(read(history), 100);
  write(history, old);
  cli(update);
  const before = read(current);
  const latest = ".stele/reports/migrations/latest/report.json";
  const report = read(latest);
  expect(cli("migration:review --prune-baselines --dry-run")).toContain(
    "0 to trash",
  );
  expect(cli(prune + " --dry-run")).toContain("1 to trash");
  expect(cli(prune, false, "n\n")).toContain("cancelled");
  expect(cli(prune, false, "")).toContain("cancelled");
  expect(read(history)).toBe(old);
  expect(existsSync(file(dir + "trash"))).toBe(false);
  expect(existsSync(file(dir + "pruning"))).toBe(false);
  expect(cli(prune, true, "yes\n")).toContain(first.id);
  expect(existsSync(file(history))).toBe(false);
  expect(read(trash)).toBe(old);
  const logs = readdirSync(file(dir + "pruning"));
  expect(logs).toHaveLength(1);
  expect(JSON.parse(read(dir + "pruning/" + logs[0]))).toMatchObject({
    confirmation: "interactive",
    status: "completed",
    summary: { trash: 1, purge: 0 },
  });
  cli(prune + " --yes");
  expect(read(trash)).toBe(old);
  const meta = JSON.parse(read(receipt));
  meta.movedAt = new Date(Date.now() - 31 * 86400000).toISOString();
  write(receipt, JSON.stringify(meta));
  expect(cli(prune + " --dry-run")).toContain("1 to purge");
  cli(prune, false, "n\n");
  expect(read(trash)).toBe(old);
  write(trash, old + " ");
  cli(prune + " --yes");
  expect(read(trash)).toBe(old + " ");
  write(trash, old);
  cli(prune + " --yes");
  expect(existsSync(file(trash))).toBe(false);
  expect(existsSync(file(receipt))).toBe(false);
  expect(readdirSync(file(dir + "pruning"))).toHaveLength(2);
  expect(read(current)).toBe(before);
  expect(read(latest)).toBe(report);
}, 20000);

it("recovers a pruned baseline by ID with its original bytes only after a successful restore", async () => {
  const { cli, read, write, file } = await project("base", ["database"]);
  cli("res Product --register");
  const dir = ".stele/baselines/migrations/";
  const cmd = "migration:review --simulate --report";
  const update = cmd + " --yes --update-baseline";
  cli(update);
  const active = dir + "current.json";
  const id = JSON.parse(read(active)).id;
  const history = dir + "history/" + id + ".json";
  const trash = dir + "trash/" + id + ".json";
  const original = ageDecision(read(history), 100);
  write(history, original);
  cli(update);
  const before = read(active);
  cli("migration:review --prune-baselines --yes --keep 1");
  const restore = cmd + " --restore-baseline " + id;
  cli(restore + " --dry-run");
  cli(restore, false, "n\n");
  cli(restore + " --yes --sample 1 --sample-from-app", false);
  expect(read(active)).toBe(before);
  expect(read(trash)).toBe(original);
  expect(existsSync(file(history))).toBe(false);
  cli(restore + " --yes");
  expect(read(history)).toBe(original);
  expect(existsSync(file(trash))).toBe(false);
  expect(existsSync(file(dir + "trash/" + id + ".receipt.json"))).toBe(false);
  expect(JSON.parse(read(active)).decision).toMatchObject({
    restoredFromId: id,
    recoveredFromTrash: true,
  });
}, 20000);

it("protects restored baselines, restore sources, invalid files and the active reference", async () => {
  const { cli, read, write, file } = await project("base", ["database"]);
  cli("res Product --register");
  const dir = "references/";
  write(
    "stele.config.ts",
    'export default {drivers:["database"],simulation:{comparison:{baseline:"references/main.json",retention:{keep:1,olderThanDays:30,trashRetentionDays:14}}}}',
  );
  const cmd = "migration:review --simulate --report --yes";
  const add = (flags: string) => {
    cli(cmd + " " + flags);
    const raw = read(dir + "main.json");
    const path = dir + "history/" + JSON.parse(raw).id + ".json";
    write(path, ageDecision(raw, 120));
    return path;
  };
  const source = add("--update-baseline");
  const eligible = add("--update-baseline");
  const restored = add("--restore-baseline " + JSON.parse(read(source)).id);
  const active = add("--update-baseline");
  const invalid = dir + "history/2022-01-01T10-30-00.000Z-abcd1234.json";
  const link = dir + "history/2022-01-02T10-30-00.000Z-abcd1234.json";
  write(invalid, "{private-data");
  symlinkSync(file(eligible), file(link));
  const result = cli("migration:review --prune-baselines --yes");
  expect(result).not.toContain("private-data");
  for (const path of [source, restored, active, invalid])
    expect(existsSync(file(path))).toBe(true);
  expect(existsSync(file(eligible))).toBe(false);
  expect(readdirSync(file(dir + "history"))).toContain(link.split("/").at(-1));
  expect(read(invalid)).toBe("{private-data");
}, 20000);

it("applies baseline retention to every target in consolidated archives and respects engine overrides", async () => {
  const { cli, read, write, file } = await project("hexagonal", [
    "database",
    "orm",
  ]);
  cli("res Article --register --persistence database");
  const dir = ".stele/baselines/migrations/";
  const update =
    "migration:review --simulate --report --update-baseline --all --yes";
  const prune = "migration:review --prune-baselines --yes";
  cli(update);
  const original = read(dir + "current.json");
  const path = dir + "history/" + JSON.parse(original).id + ".json";
  const aged = ageDecision(original, 110);
  write(path, aged);
  cli(update);
  write(
    "stele.config.ts",
    read("stele.config.ts").replace(
      "defineConfig({",
      "defineConfig({simulation:{comparison:{retention:{keep:1,olderThanDays:90,engines:{sqlite:{olderThanDays:180}}}}},",
    ),
  );
  cli(prune + " --all");
  cli(prune + " --persistence database --older-than 60d");
  cli(prune + " --all --older-than 60d 000001_create_articles");
  expect(existsSync(file(path))).toBe(true);
  cli(prune + " --all --older-than 60d");
  expect(existsSync(file(path))).toBe(false);
  expect(read(dir + "trash/" + JSON.parse(original).id + ".json")).toBe(aged);
}, 20000);

it("publishes baseline pruning outcomes and skips cleanup on simulation or comparison failure", async () => {
  const { cli, read, write, file } = await project("base", ["database"]);
  cli("res Product --register");
  const dir = ".stele/baselines/migrations/";
  const latest = ".stele/reports/migrations/latest/";
  const cmd = "migration:review --simulate --report --yes";
  const prune = cmd + " --prune-baselines --keep 1 --older-than 1d";
  cli(cmd + " --update-baseline");
  const first = read(dir + "current.json");
  const id = JSON.parse(first).id;
  const history = dir + "history/" + id + ".json";
  write(history, ageDecision(first, 20));
  cli(cmd + " --update-baseline");
  cli(prune + " --dry-run");
  const report = () => JSON.parse(read(latest + "report.json"));
  expect(report().pruning).toMatchObject({
    status: "dry-run",
    summary: { trash: 1, purge: 0 },
  });
  expect(read(latest + "report.html")).toContain("Baseline pruning");
  cli(prune + " --sample 1 --sample-from-app", false);
  expect(report().pruning.status).toBe("blocked");
  const active = JSON.parse(read(dir + "current.json"));
  active.simulations[0].durationMs = 0.01;
  write(dir + "current.json", JSON.stringify(active));
  cli(prune + " --compare --strict", false);
  expect(report().pruning.status).toBe("blocked");
  expect(existsSync(file(history))).toBe(true);
  cli(prune);
  expect(report().pruning).toMatchObject({
    status: "completed",
    summary: { trash: 1 },
  });
  expect(read(latest + "report.html")).toContain(id);
  expect(existsSync(file(history))).toBe(false);
  expect(read(dir + "current.json")).toBe(JSON.stringify(active));
}, 20000);

it("rejects unsafe prune-baselines combinations and invalid retention options", async () => {
  const { cli, write } = await project("base", ["database"]);
  const prune = "migration:review --prune-baselines";
  for (const cmd of [
    "migration:up --prune-baselines",
    "migration:review --keep 10",
    "migration:review --older-than 90d",
    ...[
      "--simulate",
      "--keep 0",
      "--keep 1.5",
      "--older-than 0d",
      "--older-than 1",
      "--older-than 1m",
      "--keep 1 --keep 2",
      "--interactive",
      "--list-baselines",
      "--simulate --report --update-baseline",
      "--simulate --report --restore-baseline",
      "--force --reason invalid",
    ].map((flag) => prune + " " + flag),
  ])
    cli(cmd, false);
  for (const retention of [
    { keep: 0 },
    { olderThanDays: -1 },
    { trashRetentionDays: 0 },
    { engines: { fake: { keep: 1 } } },
    { engines: { sqlite: { keep: 1.5 } } },
    { other: true },
    null,
  ]) {
    write(
      "stele.config.ts",
      "export default " +
        JSON.stringify({
          drivers: ["database"],
          simulation: { comparison: { retention } },
        }),
    );
    cli(prune + " --dry-run", false);
  }
}, 15000);

it("lists baseline history without simulation, paginates newest first and traces restores and overrides", async () => {
  const { cli, read, write, file } = await project("base", ["database"]);
  const list = "migration:review --list-baselines";
  const path = "refs/current.json";
  write(
    "stele.config.ts",
    'export default {drivers:["database"],simulation:{comparison:{baseline:"refs/current.json"}}}',
  );
  expect(JSON.parse(cli(list + " --json"))).toMatchObject({
    total: 0,
    limit: 10,
    offset: 0,
    activeId: null,
    entries: [],
  });
  expect(existsSync(file("refs"))).toBe(false);
  expect(existsSync(file(".stele/reports"))).toBe(false);
  cli("res Product --register");
  const cmd = "migration:review --simulate --report --yes";
  cli(cmd + " --update-baseline");
  const first = JSON.parse(read(path));
  cli(cmd + " --update-baseline --force --reason maintenance");
  const next = JSON.parse(read(path));
  cli(cmd + " --restore-baseline " + first.id + " --reason revert_index");
  const before = read(path);
  const active = JSON.parse(before);
  const report = read(".stele/reports/migrations/latest/report.json");
  const table = cli(list);
  expect(table).toContain("Baseline history");
  expect(table).toContain(active.id);
  expect(table).toContain("active");
  expect(table).not.toContain("revert_index");
  expect(cli(list + " --verbose")).toContain("revert_index");
  const page = JSON.parse(cli(list + " --json --limit 2"));
  expect(page).toMatchObject({
    schemaVersion: 1,
    total: 3,
    limit: 2,
    offset: 0,
    activeId: active.id,
    entries: [
      {
        id: active.id,
        status: "active",
        operation: "restore",
        previousId: next.id,
        restoredFromId: first.id,
        reason: "revert_index",
        compatibility: "compatible",
      },
      {
        id: next.id,
        status: "available",
        operation: "update",
        forced: true,
        reason: "maintenance",
        targets: [
          {
            driver: "database",
            engine: "sqlite",
            version: "000001_create_products",
          },
        ],
      },
    ],
  });
  expect(
    JSON.parse(cli(list + " --offset 2 --limit 1 --json")).entries[0].id,
  ).toBe(first.id);
  expect(JSON.parse(cli(list + " --offset 10 --json")).entries).toEqual([]);
  expect(read(path)).toBe(before);
  expect(read(".stele/reports/migrations/latest/report.json")).toBe(report);
  expect(readdirSync(file("refs/history"))).toHaveLength(3);
  expect(existsSync(file("app.sqlite"))).toBe(false);
}, 20000);

it("filters consolidated baselines by driver and version before pagination, including shared ORM migrations", async () => {
  const { cli, read } = await project("hexagonal", ["database", "orm"]);
  const cmd = "migration:review --simulate --report --update-baseline --yes";
  const list = "migration:review --list-baselines --json";
  const path = ".stele/baselines/migrations/current.json";
  cli("res Book --register --persistence orm");
  cli(cmd + " --persistence database");
  const first = JSON.parse(read(path));
  expect(
    JSON.parse(cli(list + " --persistence database")).entries[0].targets[0]
      .driver,
  ).toBe("orm");
  cli("res Article --register --persistence database");
  cli(cmd + " --persistence database");
  const second = JSON.parse(read(path));
  cli("res Note --register --persistence database");
  cli(cmd + " --persistence database");
  const all = JSON.parse(cli(list + " --all"));
  expect(all.total).toBe(3);
  expect(
    all.entries.map((e: { compatibility: string }) => e.compatibility),
  ).toEqual(["compatible", "partial", "partial"]);
  // The template also has initial PostgreSQL and MySQL migrations, but the
  // three snapshots above were created using SQLite only.
  const dialects = JSON.parse(cli(list + " --all --all-dialects"));
  expect(dialects.entries[0]).toMatchObject({
    compatibility: "partial",
    missing: ["orm/postgres/000001_users", "orm/mysql/000001_users"],
  });
  const direct = JSON.parse(cli(list + " --persistence database"));
  expect(direct.total).toBe(2);
  expect(
    direct.entries[0].targets.map((t: { changed: boolean }) => t.changed),
  ).toEqual([false, true]);
  expect(direct.entries[1]).toMatchObject({
    id: second.id,
    compatibility: "incompatible",
    targets: [{ driver: "database" }],
  });
  const earlier = JSON.parse(
    cli(
      list +
        " 000001_create_articles --persistence database --limit 1 --offset 1",
    ),
  );
  expect(earlier).toMatchObject({
    total: 2,
    entries: [{ id: second.id, compatibility: "compatible" }],
  });
  expect(
    JSON.parse(cli(list + " --persistence orm --offset 2")).entries[0].id,
  ).toBe(first.id);
  expect(
    JSON.parse(cli(list + " --persistence orm 000001_create_articles")).total,
  ).toBe(0);
}, 20000);

it("includes the same filtered baseline page in CLI JSON and HTML and JSON reports, including failed simulations", async () => {
  const { cli, read, write, file } = await project("base", ["database"]);
  cli("res Product --register");
  const cmd = "migration:review --simulate --report --report-dir artifacts";
  cli(cmd + " --update-baseline --yes");
  cli(cmd + " --update-baseline --yes --reason <script>test</script>");
  const path = ".stele/baselines/migrations";
  const before = read(path + "/current.json");
  const id = JSON.parse(before).id;
  const list = " --list-baselines --limit 1 --json";
  const page = JSON.parse(cli("migration:review" + list));
  expect(JSON.parse(cli(cmd + list + " --compare"))).toEqual(page);
  expect(JSON.parse(read("artifacts/latest/report.json")).baselines).toEqual(
    page,
  );
  const html = read("artifacts/latest/report.html");
  expect(html).toContain("Baseline history");
  expect(html).toContain(id);
  expect(html).not.toContain("<script>test</script>");
  expect(html).toContain("&lt;script&gt;test&lt;/script&gt;");
  write("app.sqlite", "invalid database");
  cli(cmd + list + " --sample 1 --sample-from-app", false);
  expect(JSON.parse(read("artifacts/latest/report.json"))).toMatchObject({
    status: "failed",
    baselines: page,
  });
  expect(read(path + "/current.json")).toBe(before);
  expect(readdirSync(file(path + "/history"))).toHaveLength(2);
}, 20000);

it("flags invalid baseline archives without exposing their contents or following links", async () => {
  const { cli, read, write, file } = await project("base", ["database"]);
  cli("res Product --register");
  cli("migration:review --simulate --report --update-baseline --yes");
  const dir = ".stele/baselines/migrations/";
  const current = JSON.parse(read(dir + "current.json"));
  const bad = "2025-01-01T10-30-00.000Z-abcd1234";
  const linked = "2025-01-02T10-30-00.000Z-ffff1234";
  const mismatch = "2025-01-03T10-30-00.000Z-aaaa1234";
  write(dir + "history/" + bad + ".json", "{private-data");
  write(dir + "history/" + mismatch + ".json", JSON.stringify(current));
  symlinkSync(
    file(dir + "current.json"),
    file(dir + "history/" + linked + ".json"),
  );
  const list = "migration:review --list-baselines";
  const output = cli(list + " --json");
  expect(output).not.toContain("private-data");
  expect(JSON.parse(output)).toMatchObject({
    total: 4,
    entries: [
      { id: current.id, status: "active" },
      { id: mismatch, status: "invalid" },
      { id: linked, status: "invalid" },
      { id: bad, status: "invalid" },
    ],
  });
  expect(cli(list + " --verbose")).toContain("invalid");
  write(dir + "current.json", "{private-active");
  expect(JSON.parse(cli(list + " --json")).activeStatus).toBe("invalid");
  expect(cli(list + " --verbose")).not.toContain("private-active");
}, 15000);

it("rejects unsafe combinations and invalid pagination for --list-baselines", async () => {
  const { cli, file } = await project("base", ["database"]);
  const list = "migration:review --list-baselines";
  for (const bad of [
    "migration:up --list-baselines",
    "migration:review --json",
    "migration:status --verbose",
    "migration:review --limit 1",
    "migration:review --offset 0",
    ...[
      "--limit 0",
      "--limit 1.5",
      "--offset -1",
      "--offset 9999999999999999999",
      "--limit 2 --limit 3",
      "--interactive",
      "000001_create_products --approve",
      "--simulate",
      "--simulate --report --update-baseline",
      "--simulate --report --restore-baseline",
    ].map((flags) => list + " " + flags),
  ])
    cli(bad, false);
  expect(existsSync(file(".stele/reports"))).toBe(false);
}, 15000);

it("restores a baseline from the configured history and keeps unrelated versions and both originals", async () => {
  const { cli, read, write, file } = await project("base", ["database"]);
  write(
    "stele.config.ts",
    'export default {drivers:["database"],simulation:{comparison:{baseline:"refs/active.json"}}}',
  );
  cli("res Product --register");
  const cmd = "migration:review --simulate --report";
  const update = cmd + " --update-baseline --yes";
  const path = "refs/active.json";
  const history = "refs/history/";
  const latest = ".stele/reports/migrations/latest/report.json";
  cli(update);
  const original = read(path);
  const first = JSON.parse(original);
  cli(update);
  const src = "src/entities/Product.ts";
  write(
    src,
    read(src).replace("name: string;", "name: string; price?: number;"),
  );
  cli("migration:generate price");
  cli(update);
  const before = read(path);
  const prior = JSON.parse(before);
  const restore = cmd + " --restore-baseline " + first.id;
  expect(cli(restore + " --force --reason invalid --yes", false)).toContain(
    "000002_price",
  );
  expect(read(path)).toBe(before);
  const target = restore + " 000001_create_products";
  expect(cli(target + " --dry-run")).toContain("Would restore baseline");
  expect(read(path)).toBe(before);
  expect(readdirSync(file(history))).toHaveLength(3);
  expect(cli(target + " --yes --reason rollback")).toContain(
    "Restored baseline",
  );
  const restored = JSON.parse(read(path));
  const report = JSON.parse(read(latest));
  expect(restored.id).toBe(report.id);
  expect(restored.simulations).toEqual([
    first.simulations[0],
    prior.simulations[1],
  ]);
  expect(restored.decision).toMatchObject({
    operation: "restore",
    restoredFromId: first.id,
    previousId: prior.id,
    simulationId: report.id,
    reason: "rollback",
    confirmation: "yes",
    retained: 1,
    targets: [
      {
        driver: "database",
        engine: "sqlite",
        version: "000001_create_products",
        change: "restored",
      },
    ],
    comparison: { baseline: { id: first.id, source: "history" } },
    baselineComparison: { baseline: { id: prior.id, source: "configured" } },
  });
  expect(read(history + first.id + ".json")).toBe(original);
  expect(read(history + prior.id + ".json")).toBe(before);
  expect(read(history + restored.id + ".json")).toBe(read(path));
  expect(readdirSync(file(history))).toHaveLength(4);
  cli(cmd + " --compare 000001_create_products");
  expect(JSON.parse(read(latest)).comparison.baseline.id).toBe(restored.id);
}, 20000);

it("restores all simulated SQL drivers together and rejects a partial baseline even with force", async () => {
  const { cli, read } = await project("hexagonal", ["database", "orm"]);
  cli("res Article --register --persistence database");
  cli("res Book --register --persistence orm");
  const path = ".stele/baselines/migrations/current.json";
  const cmd = "migration:review --simulate --report --yes";
  cli(cmd + " --persistence database --update-baseline");
  const first = JSON.parse(read(path));
  cli(cmd + " --all --update-baseline");
  const both = JSON.parse(read(path));
  expect(
    both.simulations.map((s: { driver: string }) => s.driver).sort(),
  ).toEqual(["database", "orm"]);
  cli(cmd + " --all --update-baseline");
  const latest = read(path);
  expect(
    cli(
      cmd +
        " --all --restore-baseline " +
        first.id +
        " --force --reason invalid",
      false,
    ),
  ).toContain("orm/sqlite/");
  expect(read(path)).toBe(latest);
  cli(cmd + " --all --restore-baseline " + both.id);
  const result = JSON.parse(read(path));
  expect(result.simulations).toEqual(both.simulations);
  expect(result.decision.comparison.summary.matched).toBe(2);
}, 20000);

it("uses the same input for baseline selection, approval and restore confirmation", async () => {
  const { cli, read, write } = await project("base", ["database"]);
  cli("res Product --register");
  const src = "src/entities/Product.ts";
  write(src, read(src).replace("name: string;", "title: string;"));
  cli("migration:generate rename");
  const path = "migrations/sqlite/versions/000002_rename.json";
  const plan = JSON.parse(read(path));
  plan.up.sql = ['ALTER TABLE "products" RENAME COLUMN "name" TO "title";'];
  plan.down.sql = ['ALTER TABLE "products" RENAME COLUMN "title" TO "name";'];
  write(path, JSON.stringify(plan));
  const active = ".stele/baselines/migrations/current.json";
  const cmd = "migration:review 000002_rename --simulate --report";
  cli(cmd + " --update-baseline --yes");
  const first = JSON.parse(read(active));
  cli(cmd + " --update-baseline --yes");
  const before = read(active);
  const restore = cmd + " --interactive --restore-baseline";
  cli(restore, false, "1\nall\nn\n");
  expect(read(active)).toBe(before);
  expect(read(path)).toBe(JSON.stringify(plan));
  cli(restore, true, "1\nall\nyes\n");
  expect(JSON.parse(read(active)).simulations).toEqual(first.simulations);
  expect(JSON.parse(read(path)).review).toEqual([]);
}, 15000);

it("selects a previous baseline interactively and cancels without changing history", async () => {
  const { cli, read, file } = await project("base", ["database"]);
  cli("res Product --register");
  const cmd = "migration:review --simulate --report";
  const restore = cmd + " --restore-baseline";
  const path = ".stele/baselines/migrations/current.json";
  const history = ".stele/baselines/migrations/history";
  expect(cli(restore, false)).toContain("history");
  cli(cmd + " --update-baseline --yes");
  const first = JSON.parse(read(path));
  cli(cmd + " --update-baseline --yes");
  const before = read(path);
  for (const input of ["\n", "99\n", "1\nn\n", "1\n"]) {
    cli(restore, false, input);
    expect(read(path)).toBe(before);
    expect(readdirSync(file(history))).toHaveLength(2);
  }
  const output = cli(restore + " 000001_create_products", true, "1\nyes\n");
  expect(output).toContain(first.id);
  expect(JSON.parse(read(path)).decision).toMatchObject({
    restoredFromId: first.id,
    confirmation: "interactive",
  });
}, 15000);

it("gates baseline restoration against the candidate and always blocks failed simulations", async () => {
  const { cli, read, write, file } = await project("base", ["database"]);
  cli("res Product --register");
  const cmd = "migration:review --simulate --report";
  const path = ".stele/baselines/migrations/current.json";
  const history = ".stele/baselines/migrations/history/";
  const latest = ".stele/reports/migrations/latest/";
  const update = cmd + " --update-baseline --yes";
  cli(update);
  const original = JSON.parse(read(path));
  const archive = history + original.id + ".json";
  cli(update);
  const current = JSON.parse(read(path));
  original.simulations[0].durationMs = 100000;
  current.simulations[0].durationMs = 0.01;
  write(archive, JSON.stringify(original));
  write(path, JSON.stringify(current));
  write(
    "stele.config.ts",
    'export default {drivers:["database"],simulation:{comparison:{engines:{sqlite:{severity:{duration:"critical"}}}}}}',
  );
  const restore = cmd + " --restore-baseline=" + original.id + " --yes";
  cli(restore);
  const report = JSON.parse(read(latest + "report.json"));
  expect(report).toMatchObject({
    status: "passed",
    comparison: { blocked: false },
    baselineComparison: { blocked: true },
  });
  expect(read(latest + "report.html")).toContain("Restore candidate");
  expect(read(latest + "report.html")).toContain(current.id);
  const before = read(path);
  const blocked = cmd + " --restore-baseline " + current.id + " --yes";
  write(history + current.id + ".json", JSON.stringify(current));
  cli(restore + " --compare " + history + current.id + ".json", false);
  expect(JSON.parse(read(latest + "report.json"))).toMatchObject({
    status: "failed",
    comparison: { blocked: false },
    requestedComparison: { blocked: true },
  });
  expect(read(path)).toBe(before);
  expect(cli(blocked, false)).toContain("critical");
  expect(read(path)).toBe(before);
  expect(JSON.parse(read(latest + "report.json"))).toMatchObject({
    status: "failed",
    comparison: { blocked: true },
  });
  write("stele.config.ts", 'export default {drivers:["database"]}');
  cli(blocked + " --strict", false);
  cli(blocked + " --force", false);
  cli(blocked + " --force --reason retry --sample 1 --sample-from-app", false);
  expect(read(path)).toBe(before);
  expect(readdirSync(file(history))).toHaveLength(3);
  cli(blocked + " --strict --force --reason accepted");
  expect(JSON.parse(read(path)).decision).toMatchObject({
    forced: true,
    reason: "accepted",
    comparison: { blocked: true },
  });
}, 20000);

it("refuses unsafe archive identifiers, mismatched snapshots and incompatible restore-baseline options", async () => {
  const { cli, read, write, file } = await project("base", ["database"]);
  cli("res Product --register");
  const cmd = "migration:review --simulate --report";
  const restore = cmd + " --restore-baseline";
  const path = ".stele/baselines/migrations/current.json";
  const history = ".stele/baselines/migrations/history/";
  const latest = ".stele/reports/migrations/latest/report.json";
  cli(cmd + " --update-baseline --yes");
  const first = JSON.parse(read(path));
  cli(cmd + " --update-baseline --yes");
  const before = read(path);
  const previousReport = read(latest);
  const other = "2024-12-01T10-30-00.000Z-abcd1234";
  symlinkSync(file(path), file(history + other + ".json"));
  for (const bad of [
    "migration:up --restore-baseline " + first.id,
    "migration:review --simulate --restore-baseline " + first.id,
    restore + " --yes",
    restore + " " + first.id + " --update-baseline",
    restore + " ../current.json",
    restore + " " + other,
    restore + "=" + first.id + " --restore-baseline=" + first.id,
  ]) {
    cli(bad, false, "1\nyes\n");
  }
  for (const bad of [
    "{private-data",
    before,
    previousReport,
    JSON.stringify({ ...first, status: "failed" }),
    JSON.stringify({ ...first, simulations: [] }),
  ]) {
    write(history + first.id + ".json", bad);
    expect(
      cli(restore + " " + first.id + " --yes --force --reason invalid", false),
    ).not.toContain("private-data");
  }
  expect(read(path)).toBe(before);
  expect(read(latest)).toBe(previousReport);
}, 20000);

it("compares the prior report, pinned and explicit baselines without mutating them", async () => {
  const { cli, read, write, file } = await project("base", ["database"]);
  cli("res Product --register");
  const cmd =
    "migration:review --simulate --report --report-dir artifacts/runs";
  const latest = "artifacts/runs/latest/report.json";
  expect(cli(cmd + " --compare", false)).toContain("baseline");
  expect(existsSync(file(latest))).toBe(false);
  cli(cmd);
  const original = read(latest);
  const first = JSON.parse(original);
  write("pinned.json", original);
  expect(cli(cmd + " --compare")).toContain("Comparison");
  const second = JSON.parse(read(latest));
  expect(second.comparison.baseline).toEqual({
    id: first.id,
    source: "latest",
  });
  expect(second.comparison.summary.matched).toBe(1);
  expect(read("artifacts/runs/" + first.id + "/report.json")).toBe(original);
  write("second.json", read(latest));
  write(
    "stele.config.ts",
    'export default {drivers:["database"],simulation:{comparison:{baseline:"pinned.json"}}}',
  );
  cli(cmd + " --compare");
  expect(JSON.parse(read(latest)).comparison.baseline).toEqual({
    id: first.id,
    source: "configured",
  });
  cli(cmd + " --compare ./second.json");
  const result = JSON.parse(read(latest));
  expect(result.comparison.baseline).toEqual({
    id: second.id,
    source: "explicit",
  });
  expect(read("artifacts/runs/latest/report.html")).toContain(second.id);
  expect(read("pinned.json")).toBe(original);
  expect(JSON.stringify(result.comparison)).not.toContain(first.id);
  const before = read(latest);
  for (const bad of [
    "{private-data",
    JSON.stringify({ ...first, schemaVersion: 9 }),
    JSON.stringify({
      ...first,
      simulations: [...first.simulations, ...first.simulations],
    }),
    JSON.stringify({
      ...first,
      simulations: [{ ...first.simulations[0], durationMs: -1 }],
    }),
  ]) {
    write("bad.json", bad);
    const error = cli(cmd + " --compare=bad.json", false);
    expect(error).toContain("baseline");
    expect(error).not.toContain("private-data");
    expect(read(latest)).toBe(before);
  }
  symlinkSync(file("pinned.json"), file("linked.json"));
  for (const bad of [
    "migration:status --compare",
    "migration:review --simulate --compare",
    cmd + " --strict",
    cmd + " --compare --compare",
    cmd + " --compare ../outside.json",
    cmd + " --compare linked.json",
    cmd + " --compare=",
  ])
    cli(bad, false);
  for (const comparison of [
    { maxUnresolvedReferences: -1 },
    { durationIncreasePercent: "50" },
    { maskingCoverageDecreasePercent: 101 },
    { engines: { fake: {} } },
    { engines: { sqlite: { severity: { duration: "fatal" } } } },
    { other: true },
  ]) {
    write(
      "stele.config.ts",
      "export default " +
        JSON.stringify({ drivers: ["database"], simulation: { comparison } }),
    );
    expect(cli(cmd, false)).toContain("comparison");
  }
}, 20000);

it("compares a removed persistence engine even when the new project has no migrations", async () => {
  const { cli, read, write } = await project("base", ["database"]);
  cli("res Product --register");
  const cmd = "migration:review --simulate --report";
  cli(cmd);
  const path = ".stele/reports/migrations/latest/report.json";
  const previous = JSON.parse(read(path));
  write("stele.config.ts", 'export default {persistence:"memory"}');
  expect(cli(cmd + " --compare", false)).toContain("1 critical");
  const data = JSON.parse(read(path));
  expect(data.comparison.baseline.id).toBe(previous.id);
  expect(data.comparison.findings[0]).toMatchObject({
    driver: "database",
    engine: "sqlite",
    rule: "missingEngine",
  });
  expect(data.status).toBe("failed");
});

it("compares before approving, persists the blocked report, and honors strict mode and engine overrides", async () => {
  const { cli, read, write } = await project("base", ["database"]);
  cli("res Product --register");
  const src = "src/entities/Product.ts";
  write(src, read(src).replace("name: string;", "title: string;"));
  cli("migration:generate rename");
  const path = "migrations/sqlite/versions/000002_rename.json";
  const plan = JSON.parse(read(path));
  plan.up.sql = ['ALTER TABLE "products" RENAME COLUMN "name" TO "title";'];
  plan.down.sql = ['ALTER TABLE "products" RENAME COLUMN "title" TO "name";'];
  write(path, JSON.stringify(plan));
  const cmd = "migration:review 000002_rename --simulate --report";
  const latest = ".stele/reports/migrations/latest/report.json";
  cli(cmd);
  const baseline = JSON.parse(read(latest));
  baseline.simulations[0].durationMs = 0.01;
  write("reference.json", JSON.stringify(baseline));
  const compare = cmd + " --compare reference.json --approve";
  expect(cli(compare + " --strict", false)).toContain("No approvals recorded");
  const blocked = JSON.parse(read(latest));
  expect(blocked).toMatchObject({
    status: "failed",
    summary: { failed: 0 },
    comparison: { strict: true, blocked: true, summary: { warning: 1 } },
  });
  expect(read(path)).toBe(JSON.stringify(plan));
  write(
    "stele.config.ts",
    'export default {drivers:["database"],simulation:{comparison:{severity:{duration:"info"},engines:{sqlite:{severity:{duration:"critical"}}}}}}',
  );
  expect(cli(compare, false)).toContain("1 critical");
  expect(read(path)).toBe(JSON.stringify(plan));
  write("stele.config.ts", 'export default {drivers:["database"]}');
  expect(cli(compare)).toContain("1 warning");
  expect(JSON.parse(read(path)).review).toEqual([]);
}, 15000);

it("reports failed simulation steps without exposing fixture values or approving the migration", async () => {
  const { cli, read, write, file } = await project("base", ["database"]);
  cli("res Product --register");
  const src = "src/entities/Product.ts";
  write(src, read(src).replace("name: string;", "title: string;"));
  cli("migration:generate rename");
  const path = "migrations/sqlite/versions/000002_rename.json";
  const plan = JSON.parse(read(path));
  plan.up.sql = ['ALTER TABLE "products" RENAME COLUMN "name" TO "title";'];
  plan.down.sql = ['ALTER TABLE "products" RENAME COLUMN "title" TO "name";'];
  write(path, JSON.stringify(plan));
  write(
    "stele.config.ts",
    'export default {drivers:["database"],simulation:{fixtures:"fixtures.json"}}',
  );
  write(
    "fixtures.json",
    JSON.stringify({
      products: [
        { id: "private-id", name: "<script>private-name</script>" },
        { id: "private-id", name: "other" },
      ],
    }),
  );
  const cmd =
    "migration:review 000002_rename --simulate --approve --report --report-dir artifacts/review";
  const output = cli(cmd, false);
  expect(output).toContain("artifacts/review/latest/report.json");
  expect(read(path)).toBe(JSON.stringify(plan));
  const json = read("artifacts/review/latest/report.json");
  const run = JSON.parse(json).simulations[0];
  expect(run).toMatchObject({
    status: "failed",
    failure: { stage: "fixture insertion" },
    cleanup: [{ status: "passed" }],
    tables: [{ name: "products", source: "fixture", inserted: 1 }],
  });
  expect(
    run.tables[0].fields.find((field: { name: string }) => field.name === "id")
      .duplicates,
  ).toBe(1);
  expect(
    output + json + read("artifacts/review/latest/report.html"),
  ).not.toContain("private-");
  for (const bad of [
    "migration:review --report",
    "migration:status --report",
    "migration:review --simulate --report-dir x",
    "migration:review --simulate --report --report-dir ../unsafe",
    "migration:review --simulate --report --report",
  ])
    cli(bad, false);
  symlinkSync(file("src"), file("unsafe"));
  cli(cmd.replace("artifacts/review", "unsafe"), false);
  expect(existsSync(file("src/latest"))).toBe(false);
  write(
    "fixtures.json",
    JSON.stringify({ products: [{ id: "one", name: "test" }] }),
  );
  mkdirSync(file("other/latest"), { recursive: true });
  write("other/latest/report.html", "unrelated");
  cli(cmd.replace("artifacts/review", "other"), false);
  expect(read("other/latest/report.html")).toBe("unrelated");
  expect(read(path)).toBe(JSON.stringify(plan));
  expect(cli(cmd + " --dry-run")).toContain("Would approve");
  expect(read(path)).toBe(JSON.stringify(plan));
  expect(cli(cmd)).toContain("Approved");
  expect(JSON.parse(read(path)).review).toEqual([]);
}, 15000);

it("reports every dialect on failure and refuses partial approval", async () => {
  const { cli, read, write } = await project("base", ["database"]);
  cli("res Product --register --all-dialects");
  const src = "src/entities/Product.ts";
  write(src, read(src).replace("name: string;", "title: string;"));
  cli("migration:generate rename --all-dialects");
  const path = "migrations/sqlite/versions/000002_rename.json";
  const plan = JSON.parse(read(path));
  plan.up.sql = ['ALTER TABLE "products" RENAME COLUMN "name" TO "title";'];
  plan.down.sql = ['ALTER TABLE "products" RENAME COLUMN "title" TO "name";'];
  write(path, JSON.stringify(plan));
  const cmd =
    "migration:review 000002_rename --simulate --all-dialects --report --approve";
  expect(cli(cmd, false)).toContain("2 failed");
  const report = JSON.parse(
    read(".stele/reports/migrations/latest/report.json"),
  );
  expect(report.summary).toMatchObject({ passed: 1, failed: 2 });
  expect(report.engines).toHaveLength(3);
  expect(
    report.simulations.map((run: { engine: string }) => run.engine).sort(),
  ).toEqual(["mysql", "postgres", "sqlite"]);
  expect(read(path)).toBe(JSON.stringify(plan));
}, 15000);

it("samples a dedicated SQLite source by default and requires explicit application access", async () => {
  const { cli, read, write, run, file } = await project("base", ["database"]);
  cli("res Product --register");
  cli("migration:up");
  run([
    "-e",
    `
    import { Database } from "bun:sqlite";
    const app = new Database("app.sqlite");
    app.run("INSERT INTO products(id,name) VALUES ('private-id','private-name')");
    app.close();
    const sample = new Database("sample.sqlite", {create:true});
    sample.run("CREATE TABLE products(id TEXT PRIMARY KEY, name TEXT); INSERT INTO products VALUES ('one','private-a'),('two','private-b'),('three','private-c');");
    sample.close();
  `,
  ]);
  const original = ["app.sqlite", "sample.sqlite"].map((name) =>
    readFileSync(file(name)),
  );
  const src = "src/entities/Product.ts";
  write(src, read(src).replace("name: string;", "title: string;"));
  cli("migration:generate rename");
  const path = "migrations/sqlite/versions/000002_rename.json";
  const plan = JSON.parse(read(path));
  plan.up.sql = ['ALTER TABLE "products" RENAME COLUMN "name" TO "title";'];
  plan.down.sql = ['ALTER TABLE "products" RENAME COLUMN "title" TO "name";'];
  write(path, JSON.stringify(plan));
  const cmd = "migration:review 000002_rename --simulate --sample 2";
  expect(cli(cmd + " --approve", false)).toContain("STELE_SAMPLE_SQLITE_URL");
  write(".env", "STELE_SAMPLE_SQLITE_URL=sqlite://private-missing.sqlite\n");
  const missing = cli(cmd, false);
  expect(missing).toContain("Sampling failed");
  expect(missing).not.toContain("private");
  expect(existsSync(file("private-missing.sqlite"))).toBe(false);
  symlinkSync(file("app.sqlite"), file("alias.sqlite"));
  write(".env", "STELE_SAMPLE_SQLITE_URL=sqlite://alias.sqlite?mode=ro\n");
  expect(cli(cmd, false)).toContain("--sample-from-app");
  write(".env", "STELE_SAMPLE_SQLITE_URL=sqlite://sample.sqlite\n");
  const result = cli(cmd + " --report");
  const report = read(".stele/reports/migrations/latest/report.json");
  const simulation = JSON.parse(report).simulations[0];
  expect(simulation).toMatchObject({
    sampled: 2,
    related: 0,
    tables: [{ name: "products", candidates: 3, sampled: 2, inserted: 2 }],
  });
  expect(simulation.tables[0].fields[1]).toMatchObject({
    name: "name",
    masked: 2,
    nulls: 0,
    duplicates: 0,
  });
  expect(
    report + read(".stele/reports/migrations/latest/report.html"),
  ).not.toMatch(/private-|sample\.sqlite|sqlite:\/\//);
  expect(result).toContain("2 sampled");
  expect(result).not.toContain("private");
  expect(cli(cmd + " --approve --dry-run")).toContain("2 sampled");
  expect(read(path)).toBe(JSON.stringify(plan));
  const applied = cli(cmd + " --sample-from-app --approve");
  expect(applied).toContain("1 sampled");
  expect(applied).not.toContain("private");
  expect(JSON.parse(read(path)).review).toEqual([]);
  expect(
    ["app.sqlite", "sample.sqlite"].map((name) => readFileSync(file(name))),
  ).toEqual(original);
}, 15000);

it("samples live SQL foreign keys and applies project rules before the simulation", async () => {
  const { cli, read, write, run } = await project("hexagonal", ["database"]);
  cli("res Book --fields owner:string --register");
  const entity = "src/domain/entities/Book.ts";
  write(
    entity,
    read(entity).replace("owner: string;", "owner: string; caption?: string;"),
  );
  cli("migration:generate caption");
  const runSql = (sql: string) =>
    run([
      "-e",
      'import {Database} from "bun:sqlite"; const db = new Database("sample.sqlite",{create:true});db.run(' +
        JSON.stringify(sql) +
        ");db.close()",
    ]);
  runSql(
    "CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT); CREATE TABLE books (id TEXT PRIMARY KEY, owner TEXT REFERENCES users(id)); INSERT INTO users VALUES ('u1','private-name');",
  );
  const configure = (username: string) =>
    write(
      "stele.config.ts",
      "export default " +
        JSON.stringify({
          architecture: "hexagonal",
          drivers: ["database"],
          simulation: {
            sampling: {
              sources: { sqlite: "sqlite://sample.sqlite" },
              rules: { users: { username } },
            },
          },
        }),
    );
  configure("shift-date");
  const cmd = "migration:review --simulate --sample 1";
  expect(cli(cmd, false)).toContain("no existing rows");
  runSql("INSERT INTO books VALUES ('one','u1');");
  const failure = cli(cmd, false);
  expect(failure).toContain("valid date");
  expect(failure).not.toContain("private-name");
  configure("username");
  expect(cli(cmd)).toContain("1 sampled · 1 related");
}, 15000);

it("rejects invalid sampling options and never creates missing sources", async () => {
  const { cli, file, write } = await project("base", ["database"]);
  cli("res Product --register");
  for (const command of [
    "migration:status --sample 1",
    "migration:review --sample 1",
    "migration:review --simulate --sample-from-app",
    "migration:review --simulate --sample 1 --all-dialects --sample-from-app",
    "migration:review --simulate --sample 1 --sample 2",
    ...["0", "1.5", "10001", "x"].map(
      (n) => "migration:review --simulate --sample " + n,
    ),
  ])
    expect(cli(command, false)).toContain("--sample");
  expect(
    cli("migration:review --simulate --sample 1 --sample-from-app", false),
  ).toContain("existing");
  expect(existsSync(file("app.sqlite"))).toBe(false);
  for (const sampling of [
    { rules: { products: { name: "keep" } } },
    { references: { "products.user": "unknown" } },
    { sources: { sqlite: "mysql://localhost/app" } },
    { foo: true },
  ]) {
    write(
      "stele.config.ts",
      "export default " +
        JSON.stringify({ drivers: ["database"], simulation: { sampling } }),
    );
    expect(cli("migration:review", false)).toContain("sampling");
  }
}, 15000);

it("simulates required approvals with populated tables, rejects unsafe changes and accepts project fixtures", async () => {
  const { cli, read, write, file, parent } = await project("module", [
    "database",
  ]);
  cli("res Book --register");
  const src = "src/modules/book/book.entity.ts";
  write(
    src,
    read(src).replace("name: string;", "name: string; price: number;"),
  );
  cli("migration:generate price");
  const planPath = "migrations/sqlite/versions/000002_price.json";
  const plan = JSON.parse(read(planPath));
  plan.up.sql = [
    'ALTER TABLE "books" ADD COLUMN "price" DOUBLE PRECISION NOT NULL;',
  ];
  plan.down.sql = ['ALTER TABLE "books" DROP COLUMN "price";'];
  write(planPath, JSON.stringify(plan));
  const cmd = "migration:review 000002_price --approve";
  write(
    "stele.config.ts",
    'export default {architecture:"module",drivers:["database"],simulation:{required:true}}',
  );
  expect(cli(cmd, false)).toContain("Simulation failed");
  expect(
    readdirSync(parent).filter((name) => name.startsWith("stele-simulation-")),
  ).toEqual([]);
  expect(cli("migration:review --interactive", false, "all\n")).toContain(
    "Simulation failed",
  );
  expect(read(planPath)).toBe(JSON.stringify(plan));
  write(
    "stele.config.ts",
    'export default {architecture:"module",drivers:["database"],simulation:{required:true,fixtures:"fixtures.json"}}',
  );
  write(
    "fixtures.json",
    JSON.stringify({
      books: [
        { id: "a", name: "secret-fixture" },
        { id: "a", name: "b" },
      ],
    }),
  );
  const failure = cli(cmd, false);
  expect(failure).toContain("fixture");
  expect(failure).not.toContain("secret-fixture");
  write("fixtures.json", JSON.stringify({ books: [] }));
  expect(cli(cmd)).toContain("Simulation passed");
  expect(
    readdirSync(parent).filter((name) => name.startsWith("stele-simulation-")),
  ).toEqual([]);
  expect(JSON.parse(read(planPath)).review).toEqual([]);
  expect(existsSync(file("app.sqlite"))).toBe(false);
}, 15000);

it("simulates ORM indexes against a temporary SQLite history and leaves interrupted approvals pending", async () => {
  const { cli, read, write, file } = await project("hexagonal", [
    "database",
    "orm",
  ]);
  cli("res Book --register");
  const entity = "src/infrastructure/persistence/entities/BookEntity.ts";
  write(
    entity,
    read(entity).replace(
      "name: Column.string(),",
      "name: Column.string().index(),",
    ),
  );
  cli("migration:generate book_index --all");
  const dir = "migrations/sqlite/000003_book_index/";
  const pending = read(dir + "schema.pending.json");
  const command = "migration:review 000003_book_index --simulate";
  expect(cli(command + " --all").match(/Simulation passed/g)).toHaveLength(1);
  expect(read(dir + "schema.pending.json")).toBe(pending);
  const old = "migrations/sqlite/000002_create_books/up.sql";
  const original = read(old);
  write(old, original + "\nATTACH DATABASE 'other.sqlite' AS other;");
  cli(command + " --approve", false);
  expect(existsSync(file("other.sqlite"))).toBe(false);
  expect(read(dir + "schema.pending.json")).toBe(pending);
  write(old, original);
  cli(command + " --persistence database --approve");
  expect(read(dir + "schema.json")).toBe(pending);
  expect(existsSync(file("app.sqlite"))).toBe(false);
}, 15000);

it("simulates generated ORM references with custom parent fixtures before child rows", async () => {
  const { cli, read, write } = await project("hexagonal", ["orm"]);
  cli("res Book --register --no-migration");
  const file = "src/infrastructure/persistence/entities/BookEntity.ts";
  write(
    file,
    'import { UserEntity } from "./UserEntity";\n' +
      read(file).replace(
        "name: Column.string(),",
        "name: Column.string(), owner: Column.string(36).references(()=>UserEntity),",
      ),
  );
  cli("migration:generate books");
  write(
    file,
    read(file).replace(
      "name: Column.string(),",
      "name: Column.string().index(),",
    ),
  );
  cli("migration:generate index");
  write(
    "stele.config.ts",
    read("stele.config.ts").replace(
      "defineConfig({",
      'defineConfig({simulation:{fixtures:"fixtures.json"},',
    ),
  );
  write(
    "fixtures.json",
    JSON.stringify({ users: [{ id: "owner", username: "Ada" }] }),
  );
  expect(cli("migration:review 000003_index --simulate")).toContain(
    "3 fixture rows",
  );
  write(
    "fixtures.json",
    JSON.stringify({ books: [{ id: "1", name: "test", owner: "missing" }] }),
  );
  expect(
    cli("migration:review 000003_index --simulate --approve", false),
  ).toContain("foreign key");
}, 15000);

it("samples ORM parents once and fails closed on broken foreign keys", async () => {
  const { cli, read, write, run } = await project("hexagonal", ["orm"]);
  cli("res Book --register --no-migration");
  const entity = "src/infrastructure/persistence/entities/BookEntity.ts";
  write(
    entity,
    'import { UserEntity } from "./UserEntity";\n' +
      read(entity).replace(
        "name: Column.string(),",
        "name: Column.string(), owner: Column.string(36).references(()=>UserEntity),",
      ),
  );
  cli("migration:generate books");
  cli("migration:up");
  const execute = (sql: string) =>
    run([
      "-e",
      'import { Database } from "bun:sqlite";const db=new Database("app.sqlite");db.run(' +
        JSON.stringify(sql) +
        ");db.close()",
    ]);
  execute(
    "INSERT INTO users (id,username) VALUES ('private-owner','private-name'); INSERT INTO books (id,name,owner) VALUES ('one','name-a','private-owner'),('two','name-b','private-owner');",
  );
  write(
    entity,
    read(entity).replace(
      "name: Column.string(),",
      "name: Column.string().index(),",
    ),
  );
  cli("migration:generate index");
  const cmd =
    "migration:review 000003_index --simulate --sample 2 --sample-from-app --report";
  const result = cli(cmd);
  expect(result).toContain("2 sampled · 1 related");
  expect(result).not.toContain("private");
  const reportPath = ".stele/reports/migrations/latest/report.json";
  const data = JSON.parse(read(reportPath)).simulations[0];
  expect(data.driver).toBe("orm");
  expect(data.masking).toMatchObject({
    values: 8,
    rules: { username: 1, auto: 7 },
  });
  expect(data.changes).toContainEqual(
    expect.objectContaining({ kind: "index", after: "books.name" }),
  );
  expect(data.relationships).toEqual([
    {
      from: "books.owner",
      to: "users.id",
      links: 2,
      parents: 1,
      unresolved: 0,
    },
  ]);
  expect(
    data.tables.find((t: { name: string }) => t.name === "users").fields,
  ).toContainEqual(
    expect.objectContaining({
      name: "username",
      masked: 1,
      rules: { username: 1 },
    }),
  );
  expect(read(reportPath)).not.toContain("private");
  execute("PRAGMA foreign_keys=OFF; DELETE FROM users;");
  const error = cli(cmd + " --approve", false);
  expect(error).toContain("reference");
  expect(error).not.toContain("private");
  expect(
    JSON.parse(read(reportPath)).simulations[0].relationships[0].unresolved,
  ).toBe(1);
  expect(cli("migration:review")).toContain("000003_index");
}, 15000);

it("samples a self-referencing ORM tree in parent-first order", async () => {
  const { cli, read, write, run } = await project("hexagonal", ["orm"]);
  cli("res Book --register --no-migration");
  const entity = "src/infrastructure/persistence/entities/BookEntity.ts";
  write(
    entity,
    read(entity).replace(
      "name: Column.string(),",
      "name: Column.string(), parent: Column.string(36).nullable().references(()=>BookEntity),",
    ),
  );
  cli("migration:generate books");
  cli("migration:up");
  run([
    "-e",
    `
    import {Database} from "bun:sqlite";
    const db=new Database("app.sqlite");
    db.run("INSERT INTO books (id,name,parent) VALUES ('root','a',NULL),('child','longer','root');");
    db.close();
  `,
  ]);
  write(
    entity,
    read(entity).replace(
      "name: Column.string(),",
      "name: Column.string().index(),",
    ),
  );
  cli("migration:generate index");
  expect(
    cli(
      "migration:review 000003_index --simulate --sample 1 --sample-from-app",
    ),
  ).toContain("1 sampled · 1 related");
}, 15000);

it("simulates multiple standalone SQL resources alongside the hexagonal users table", async () => {
  const { cli } = await project("hexagonal", ["database"]);
  cli(
    "res Product --fields name:string,price:number,active:boolean --register --all-dialects",
  );
  cli("res Document --register --no-migration");
  cli("res UserDatabase --register");
  expect(cli("migration:review --simulate --persistence database")).toContain(
    "4 fixture rows",
  );
}, 15000);

it("simulates ordinary creation versions and rejects invalid simulation options", async () => {
  const { cli, write, file } = await project("base", ["database"]);
  cli("res Category --register");
  expect(cli("migration:review --simulate")).toContain(
    "000001_create_categories",
  );
  cli("migration:review 000001_create_categories --simulate --approve", false);
  for (const simulation of [
    { required: 1 },
    { fixtures: "../out.json" },
    { servers: { sqlite: "sqlite://app.sqlite" } },
    { servers: { postgres: "mysql://localhost/app" } },
  ]) {
    write(
      "stele.config.ts",
      "export default " + JSON.stringify({ drivers: ["database"], simulation }),
    );
    cli("migration:review --simulate", false);
  }
  expect(existsSync(file("app.sqlite"))).toBe(false);
  expect((await project()).cli("migration:review --simulate")).toContain(
    "No migrations",
  );
}, 15000);

it("generates a User resource in a project without the sample and defaults to name", async () => {
  const { cli, run, routes } = await project();
  cli("res User --register");
  const body =
    routes()["/users"].post.requestBody.content["application/json"].schema;
  expect(body.required).toEqual(["name"]);
  run(["test", "tests/user.test.ts"]);
});

it("checks local resource templates before registering any part of the feature", async () => {
  const { file, read, write, cli } = await project("module");
  const before = read("src/Application.ts");
  cli("template add resource");
  write(".stele/templates/resource/service.ts.tpl", "export class Broken {");
  expect(cli("res Book --register", false)).toContain("book.service.ts");
  expect(read("src/Application.ts")).toBe(before);
  expect(existsSync(file("src/modules/book"))).toBe(false);
});

it("selects only the requested resource backend when the rest of the app uses another driver", async () => {
  const { cli, run, file } = await project("hexagonal", [
    "database",
    "mongodb",
  ]);
  symlinkSync(
    join(root, "stele-database"),
    file("node_modules/stele-database"),
  );
  cli("res Product --persistence database --register");
  const provider = run([
    "-e",
    `
    import {ConfigService} from "stele-core";
    import {productProviders} from "./src/bootstrap/ProductProviders";
    for (const driver of ["mongodb","memory"]) {
      console.log(productProviders(new ConfigService({PERSISTENCE_DRIVER:driver}))[0].source.implementation.name);
    }
  `,
  ]);
  expect(provider.trim().split("\n")).toEqual([
    "SqlProductRepository",
    "InMemoryProductRepository",
  ]);
});
