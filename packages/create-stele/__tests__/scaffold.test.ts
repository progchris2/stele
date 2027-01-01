import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scaffold, type ScaffoldOptions } from "../src/scaffold";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "create-stele-test-"));
  temporaryDirectories.push(directory);
  return directory;
}

function options(overrides: Partial<ScaffoldOptions> = {}): ScaffoldOptions {
  return {
    projectName: "my-app",
    template: "base",
    pkgManager: "bun",
    install: false,
    onStep: () => {},
    ...overrides,
  };
}

describe("scaffold", () => {
  it.each([
    "base",
    "module",
    "hexagonal",
    "twig",
    "inertia-react",
    "inertia-vue",
    "inertia-svelte",
  ] as const)(
    "combines optional packages on %s without changing routes or connecting services",
    async (template) => {
      const cwd = await temporaryDirectory();
      const generate = async (
        projectName: string,
        extensions: ScaffoldOptions["extensions"],
      ) => {
        await scaffold(options({ template, projectName, extensions }), { cwd });
        const read = (file: string) =>
          readFile(join(cwd, projectName, file), "utf8");
        return {
          pkg: JSON.parse(await read("package.json")),
          ts: JSON.parse(await read("tsconfig.json")),
          source: await read("src/Application.ts"),
          env: await read(".env.example"),
          readme: await read("README.md"),
          ignored: await read(".gitignore"),
        };
      };
      const plain = await generate("plain", []);
      const web = template === "twig" || template.startsWith("inertia-");
      expect(plain.pkg.dependencies["stele-view"]).toBe(
        web ? "^1.0.0" : undefined,
      );
      expect(plain.env).not.toMatch(/DATABASE_URL|MONGODB_URL/);
      const mixed = await generate("mixed", ["orm", "mongodb", "view"]);
      expect(mixed.pkg.dependencies).toEqual({
        ...plain.pkg.dependencies,
        "stele-core": template === "hexagonal" ? "^1.2.0" : "^1.1.1",
        "stele-view": "^1.0.0",
        "stele-database": "^0.1.0",
        "stele-orm": "^0.1.0",
        "stele-mongodb": "^0.1.0",
      });
      expect(mixed.pkg.scripts).toEqual(plain.pkg.scripts);
      expect(mixed.pkg.devDependencies).toEqual(plain.pkg.devDependencies);
      expect(mixed.ts.compilerOptions.lib).toEqual([
        "ESNext",
        "DOM",
        "DOM.Iterable",
      ]);
      expect(mixed.ts.compilerOptions.types).toEqual(
        plain.ts.compilerOptions.types,
      );
      expect(mixed.source).toBe(plain.source);
      expect(mixed.env).toContain(plain.env);
      expect(mixed.env.match(/^DATABASE_URL=sqlite:/gm)).toHaveLength(1);
      expect(mixed.env.match(/^MONGODB_URL=mongodb:/gm)).toHaveLength(1);
      expect(mixed.ignored).toContain("app.sqlite");
      for (const token of [
        "DatabaseService",
        "stele.config.ts",
        "MongoService",
      ])
        expect(mixed.readme).toContain(token);
      expect(mixed.readme.match(/^## Stele View$/gm)).toHaveLength(1);
      expect(mixed.readme.includes("dev:assets")).toBe(web);
    },
  );

  it("keeps SQL, MongoDB and View independent and deduplicates ORM dependencies", async () => {
    const cwd = await temporaryDirectory();
    for (const extension of ["database", "mongodb", "view", "orm"] as const) {
      const extensions =
        extension === "orm"
          ? (["database", "orm", "database"] as const)
          : [extension];
      await scaffold(options({ projectName: extension, extensions }), { cwd });
      const { dependencies } = await Bun.file(
        join(cwd, extension, "package.json"),
      ).json();
      const env = await readFile(join(cwd, extension, ".env.example"), "utf8");
      const sql = extension === "database" || extension === "orm";
      expect(Object.keys(dependencies).sort()).toEqual(
        [
          ...new Set([
            "stele-core",
            ...extensions.map((key) => "stele-" + key),
          ]),
        ].sort(),
      );
      expect(dependencies["stele-core"]).toBe(
        extension === "view" ? "^1.0.1" : "^1.1.1",
      );
      expect(env.match(/^DATABASE_URL=/gm) ?? []).toHaveLength(sql ? 1 : 0);
      expect(env.includes("MONGODB_URL=")).toBe(extension === "mongodb");
    }
  });

  it("rejects unrecognized package names before creating files", async () => {
    const cwd = await temporaryDirectory();
    await expect(
      // @ts-expect-error The runtime boundary must reject arbitrary dependencies as well.
      scaffold(options({ extensions: ["untrusted"] }), { cwd }),
    ).rejects.toThrow(/extension/i);
    await scaffold(options(), { cwd });
  });

  it.each(["base", "module", "hexagonal"] as const)(
    "generates the %s template with only the public stele-core dependency",
    async (template) => {
      const cwd = await temporaryDirectory();
      await scaffold(options({ template }), { cwd });
      const project = join(cwd, "my-app");
      const manifest = await Bun.file(join(project, "package.json")).json();
      expect(manifest.dependencies).toEqual({
        "stele-core": template === "hexagonal" ? "^1.2.0" : "^1.0.1",
      });
      const application = await readFile(
        join(project, "src/Application.ts"),
        "utf8",
      );
      expect(application).toContain('from "stele-core"');
    },
  );

  it("keeps the hexagonal core independent of Stele and HTTP adapters", async () => {
    const cwd = await temporaryDirectory();
    await scaffold(options({ template: "hexagonal" }), { cwd });
    const read = (file: string) => readFile(join(cwd, "my-app", file), "utf8");
    for (const file of [
      "domain/entities/User",
      "domain/ports/UserRepository",
      "domain/ports/IdGenerator",
      "application/use-cases/CreateUser",
      "application/use-cases/GetUser",
    ]) {
      expect(await read("src/" + file + ".ts")).not.toMatch(
        /stele-core|infrastructure|bootstrap|HttpContext|HttpException/,
      );
    }
    const providers = await read("src/bootstrap/providers.ts");
    for (const scope of ["singleton", "request", "transient"])
      expect(providers).toContain("." + scope + "()");
    expect(await read("README.md")).toContain("bun test tests/users.test.ts");
  });

  it.each([
    [[], []],
    [["view"], []],
    [["database"], ["database"]],
    [["orm"], ["orm"]],
    [["mongodb"], ["mongodb"]],
    [
      ["mongodb", "database"],
      ["database", "mongodb"],
    ],
    [
      ["mongodb", "orm", "orm"],
      ["orm", "mongodb"],
    ],
    [
      ["database", "orm", "mongodb"],
      ["orm", "database", "mongodb"],
    ],
  ] as const)(
    "wires only the requested hexagonal drivers for %j",
    async (extensions, expected) => {
      const cwd = await temporaryDirectory();
      await scaffold(options({ template: "hexagonal", extensions }), { cwd });
      const read = (file: string) => Bun.file(join(cwd, "my-app", file));
      const bindings = await read("src/bootstrap/persistence.ts").text();
      const env = await read(".env.example").text();
      const guide = await read("README.md").text();
      const selected: readonly string[] = expected;
      const [setup] = guide.split("bun run dev");
      expect(setup.includes("MONGODB_URL")).toBe(selected[0] === "mongodb");
      for (const [driver, name] of [
        ["database", "Sql"],
        ["orm", "Orm"],
        ["mongodb", "Mongo"],
      ] as const) {
        expect(
          await read(
            "src/infrastructure/persistence/" + name + "UserRepository.ts",
          ).exists(),
        ).toBe(selected.includes(driver));
        expect(bindings.includes('case "' + driver + '"')).toBe(
          selected.includes(driver),
        );
      }
      const orm = selected.includes("orm");
      expect(await read("stele-orm.config.ts").exists()).toBe(false);
      expect((await read("stele.config.ts").text()).includes("orm: {")).toBe(
        orm,
      );
      expect(await read("migrations/001_users.sql").exists()).toBe(
        selected.includes("database") && !orm,
      );
      for (const dialect of ["sqlite", "mysql", "postgres"]) {
        for (const file of ["schema.json", "up.sql", "down.sql"])
          expect(
            await read(
              "migrations/" + dialect + "/000001_users/" + file,
            ).exists(),
          ).toBe(orm);
      }
      expect(await read("tests/persistence.test.ts").exists()).toBe(
        expected.length > 0,
      );
      expect(bindings).toContain(
        'config.get("PERSISTENCE_DRIVER", "' + (expected[0] ?? "memory") + '")',
      );
      if (expected.length) {
        expect(env).toContain("PERSISTENCE_DRIVER=" + expected[0]);
        expect(guide).not.toContain("démarre sans connexion");
      }
    },
  );

  it("validates the project name at the programmatic boundary", async () => {
    const cwd = await temporaryDirectory();

    await expect(
      scaffold(options({ projectName: "../outside" }), { cwd }),
    ).rejects.toThrow("minuscules, chiffres et tirets");
    expect(await Bun.file(join(cwd, "outside")).exists()).toBe(false);
  });

  it("refuses an existing target and preserves its contents", async () => {
    const cwd = await temporaryDirectory();
    const target = join(cwd, "my-app");
    const sentinel = join(target, "keep.txt");
    await mkdir(target);
    await writeFile(sentinel, "do not overwrite", "utf8");

    await expect(scaffold(options(), { cwd })).rejects.toThrow(
      "Le répertoire cible existe déjà",
    );

    expect(await readFile(sentinel, "utf8")).toBe("do not overwrite");
    expect(await Bun.file(join(target, "package.json")).exists()).toBe(false);
  });

  it("keeps generated files when dependency installation fails", async () => {
    const cwd = await temporaryDirectory();
    const installationError = new Error("synthetic install failure");

    await expect(
      scaffold(options({ install: true }), {
        cwd,
        installDependencies: async () => {
          throw installationError;
        },
      }),
    ).rejects.toBe(installationError);

    const target = join(cwd, "my-app");
    expect(await Bun.file(join(target, "package.json")).exists()).toBe(true);
    expect(await Bun.file(join(target, "main.ts")).exists()).toBe(true);
  });

  it.each(["base", "module", "hexagonal"] as const)(
    "generates the %s template with injectable archive dependency",
    async (template) => {
      const cwd = await temporaryDirectory();
      await scaffold(
        options({
          template,
          coreDependency: "file:/tmp/stele-core.tgz",
        }),
        { cwd },
      );

      const target = join(cwd, "my-app");
      const manifest = await Bun.file(join(target, "package.json")).json();
      const tsconfig = await Bun.file(join(target, "tsconfig.json")).json();
      const application = await readFile(
        join(target, "src/Application.ts"),
        "utf8",
      );

      expect(manifest.dependencies["stele-core"]).toBe(
        "file:/tmp/stele-core.tgz",
      );
      expect(tsconfig.compilerOptions.types).toEqual(["bun"]);
      expect(application).toContain("extends SteleApplication");
      expect(
        await Bun.file(join(target, "src/conf/routes/routes.yml")).exists(),
      ).toBe(false);
      if (template === "module") {
        for (const [file, base] of [
          ["module", "Module"],
          ["controller", "Controller"],
          ["service", "Service"],
          ["routes", "RouteGroup"],
        ]) {
          const content = await readFile(
            join(target, "src/modules/hello/hello." + file + ".ts"),
            "utf8",
          );
          expect(content).toContain("extends " + base);
          expect(content).toContain('from "stele-core"');
        }
      }
    },
  );
});
