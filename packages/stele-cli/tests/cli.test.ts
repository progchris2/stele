import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import manifest from "../package.json";

const root = resolve(import.meta.dirname, "..");
let cwd: string;
const file = (name: string) => join(cwd, name);
const read = (name: string) => readFileSync(file(name), "utf8");

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "stele-cli-"));
  // The standalone tool must work without the HTTP framework installed.
  mkdirSync(file("node_modules/@progchris"), {recursive: true});
  symlinkSync(root, file("node_modules/@progchris/stele-cli"));
  writeFileSync(file("package.json"), '{"private":true,"type":"module"}');
  writeFileSync(
    file("stele.config.ts"),
    'import { defineConfig } from "@progchris/stele-cli/config"; export default defineConfig({ drivers: ["database"] });',
  );
});

afterEach(() => rmSync(cwd, { force: true, recursive: true }));

function invoke(args: string[], status = 0) {
  const result = spawnSync("bun", ["--no-env-file", ...args], {
    cwd,
    encoding: "utf8",
    env: { PATH: process.env.PATH, DATABASE_URL: "sqlite://app.sqlite" },
    timeout: 8000,
  });
  expect(result.status, result.stderr + result.stdout).toBe(status);
  return status ? result.stderr : result.stdout;
}

const bin = join(root, "bin/stele.ts");
const cli = (...args: string[]) => invoke([bin, ...args]);

it("uses the CLI version by default and lets a compatibility launcher keep its own", () => {
  expect(cli("--version")).toBe(manifest.version + "\n");
  expect(
    invoke([
      "-e",
      'import {main} from "@progchris/stele-cli"; await main(["-v"], "1.2.3")',
    ]),
  ).toBe("1.2.3\n");
  const help = cli("-h");
  expect(help).toContain("stele generate resource");
  expect(help).toContain("stele migration:cleanup");
});

it("loads configuration and project overrides from the working directory", () => {
  cli("template", "add", "controller");
  const template = ".stele/templates/controller/controller.ts.tpl";
  expect(read(template)).toContain("{{name}}Controller");
  writeFileSync(file(template), "export class {{name}}Controller {}\n");
  cli("co", "OrderItem", "--dry-run");
  const output = "src/controllers/OrderItemController.ts";
  expect(existsSync(file(output))).toBe(false);
  cli("co", "order-item");
  expect(read(output)).toBe("export class OrderItemController {}\n");
});

it("reports the direct dependency's version whichever binary was linked", () => {
  const core = file("node_modules/stele-core");
  mkdirSync(core);
  const dependencies = { "stele-core": "^1.2.0" };
  writeFileSync(file("package.json"), JSON.stringify({ dependencies }));
  writeFileSync(
    join(core, "package.json"),
    JSON.stringify({
      name: "stele-core",
      version: "1.2.3",
      exports: "./index.ts",
    }),
  );
  // Neither the framework nor the project should be loaded for --version.
  const forbidden = "process.exit(2)";
  writeFileSync(join(core, "index.ts"), forbidden);
  writeFileSync(file("stele.config.ts"), forbidden);
  const legacy = () =>
    invoke([
      "-e",
      'import {main} from "@progchris/stele-cli"; await main(["-v"], "1.2.3")',
    ]);
  expect(cli("--version")).toBe("1.2.3\n");
  expect(legacy()).toBe("1.2.3\n");

  writeFileSync(
    file("package.json"),
    JSON.stringify({
      dependencies,
      devDependencies: { "@progchris/stele-cli": "^0.1.0" },
    }),
  );
  expect(cli("--version")).toBe(manifest.version + "\n");
  expect(legacy()).toBe(manifest.version + "\n");
});

it("registers a resource and applies the same version that migration:status finds", () => {
  symlinkSync(
    join(root, "node_modules/typescript"),
    file("node_modules/typescript"),
  );
  mkdirSync(file("src"));
  writeFileSync(file("src/Application.ts"), "export class Application {}\n");
  cli("res", "Category", "--register");
  expect(read("src/Application.ts")).toContain("categoryProviders");
  expect(read("src/entities/Category.ts")).toContain("class Category");
  expect(read("migrations/sqlite/create_categories.sql")).toContain(
    "categories",
  );
  expect(cli("migration:status")).toContain(
    "pending  000001_create_categories",
  );
  cli("migration:up");
  expect(cli("migration:status")).toContain(
    "applied  000001_create_categories",
  );
}, 15000);

it("masks database URLs in CLI errors and sets a failing exit code", () => {
  writeFileSync(
    file("stele.config.ts"),
    'throw new Error("Cannot use postgres://user:secret@localhost/app");',
  );
  expect(invoke([bin, "template", "list"], 1)).toBe(
    "Cannot use [database URL]\n",
  );
});
