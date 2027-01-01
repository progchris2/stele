import { dirname, relative } from "node:path";
import type { Project } from "./project";

export function names(input: string) {
  if (!/^[A-Za-z][A-Za-z0-9]*(?:[-_][A-Za-z0-9]+)*$/.test(input))
    throw new Error(
      "Expected a component name such as OrderItem or order-item",
    );
  const name = input
    .split(/[-_]/)
    .map((word) => word[0]!.toUpperCase() + word.slice(1))
    .join("");
  const kebab = name
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase();
  const table = kebab.replaceAll("-", "_");
  return {
    name,
    kebab,
    camel: name[0]!.toLowerCase() + name.slice(1),
    table,
    token: table.toUpperCase(),
  };
}
export type Names = ReturnType<typeof names>;

export function from(file: string, target: string) {
  const path = relative(dirname(file), target)
    .replace(/\.ts$/, "")
    .replaceAll("\\", "/");
  return path.startsWith(".") ? path : "./" + path;
}

export function pluralize(word: string) {
  if (/[^aeiou]y$/i.test(word)) return word.slice(0, -1) + "ies";
  return word + (/(?:s|sh|ch|x|z)$/i.test(word) ? "es" : "s");
}

export function layout(project: Project, n: Names) {
  const { name, kebab } = n;
  const { architecture } = project.settings;
  const hex = architecture === "hexagonal";
  const local = (suffix: string) =>
    "src/modules/" + kebab + "/" + kebab + "." + suffix + ".ts";
  const file = (
    suffix: string,
    folder: string,
    base: string,
    hexFolder = folder,
  ) =>
    architecture === "module"
      ? local(suffix)
      : "src/" + (hex ? hexFolder : folder) + "/" + base + ".ts";
  const repo = (slug: string, prefix: string) =>
    file(
      slug + ".repository",
      "repositories",
      prefix + name + "Repository",
      "infrastructure/persistence",
    );
  const userDb = "src/infrastructure/persistence/UserDatabase.ts";
  const database =
    hex && project.read(userDb) !== undefined
      ? userDb
      : "src/bootstrap/ResourceDatabase.ts";
  return {
    entity: file("entity", "entities", name, "domain/entities"),
    port: file(
      "repository",
      "repositories",
      name + "Repository",
      "domain/ports",
    ),
    service: file("service", "services", name + "Service"),
    module: local("module"),
    input: file("input", "validators", name + "Input", "infrastructure/http"),
    controller: file(
      "controller",
      "controllers",
      name + "Controller",
      "infrastructure/http",
    ),
    routes: file("routes", "routes", name + "Routes", "infrastructure/http"),
    providers: file("providers", "bootstrap", name + "Providers"),
    ormEntity: file(
      "orm-entity",
      "repositories/entities",
      name + "Entity",
      "infrastructure/persistence/entities",
    ),
    connection: database,
    memory: repo("memory", "InMemory"),
    database: repo("sql", "Sql"),
    orm: repo("orm", "Orm"),
    mongodb: repo("mongo", "Mongo"),
    tests: "tests/" + kebab + ".test.ts",
    ormConfig: project.ormConfigFile,
  };
}
