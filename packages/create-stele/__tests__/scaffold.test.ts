import { afterEach, describe, expect, it } from "vitest";
import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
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

function options(
  overrides: Partial<ScaffoldOptions> = {},
): ScaffoldOptions {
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
  it.each(["base", "module"] as const)(
    "generates the %s template with only the public stele-core dependency",
    async (template) => {
      const cwd = await temporaryDirectory();
      await scaffold(options({ template }), { cwd });
      const project = join(cwd, "my-app");
      const manifest = await Bun.file(join(project, "package.json")).json();
      expect(manifest.dependencies).toEqual({ "stele-core": "^1.0.1" });
      const application = await readFile(join(project, "src/Application.ts"), "utf8");
      expect(application).toContain('from "stele-core"');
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

  it.each(["base", "module"] as const)(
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
      expect(await Bun.file(join(target,"src/conf/routes/routes.yml")).exists()).toBe(false);
      if (template === "module") {
        for (const [file,base] of [["module","Module"],["controller","Controller"],["service","Service"],["routes","RouteGroup"]]) {
          const content = await readFile(join(target, "src/modules/hello/hello." + file + ".ts"), "utf8");
          expect(content).toContain("extends " + base);
          expect(content).toContain('from "stele-core"');
        }
      }
    },
  );
});
