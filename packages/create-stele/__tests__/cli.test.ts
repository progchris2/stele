import { afterEach, describe, expect, it } from "vitest";
import { chmod, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { parseCliArguments } from "../src/cli";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "create-stele-cli-test-"));
  temporaryDirectories.push(directory);
  return directory;
}

describe("CLI arguments", () => {
  it("accepts only known extension names and combines selections", () => {
    expect(
      parseCliArguments([
        "demo",
        "--with",
        "orm,stele-mongodb",
        "--with",
        "view",
      ]),
    ).toEqual({
      projectName: "demo",
      extensions: ["orm", "mongodb", "view"],
    });
    for (const value of [
      "",
      "other",
      "orm,,view",
      "orm,",
      "--install",
      "constructor",
      "stele-core",
      "orm@latest",
    ]) {
      expect(() => parseCliArguments(["--with", value])).toThrow("--with");
    }
    expect(() => parseCliArguments(["--with"])).toThrow("--with");
  });

  it("parses a complete non-interactive invocation", () => {
    expect(
      parseCliArguments([
        "my-app",
        "--template",
        "module",
        "--package-manager",
        "pnpm",
        "--no-install",
      ]),
    ).toEqual({
      projectName: "my-app",
      template: "module",
      pkgManager: "pnpm",
      install: false,
    });
  });

  it("rejects unsupported options and values", () => {
    expect(() => parseCliArguments(["--template", "other"])).toThrow(
      "--template doit valoir base, module, hexagonal, twig, inertia-vue, inertia-react, inertia-svelte",
    );
    expect(() => parseCliArguments(["--unknown"])).toThrow("Option inconnue");
  });

  it("exits non-zero and preserves generated files when install fails", async () => {
    if (process.platform === "win32") return;

    const cwd = await temporaryDirectory();
    const fakeBin = join(cwd, "bin");
    await mkdir(fakeBin);
    const fakeNpm = join(fakeBin, "npm");
    await writeFile(
      fakeNpm,
      "#!/bin/sh\necho 'synthetic install failure' >&2\nexit 42\n",
      "utf8",
    );
    await chmod(fakeNpm, 0o755);

    const cliEntry = join(
      import.meta.dirname ?? import.meta.dir,
      "../bin/create-stele.ts",
    );
    const child = Bun.spawn(
      [
        process.execPath,
        "run",
        cliEntry,
        "failing-app",
        "--template",
        "base",
        "--package-manager",
        "npm",
        "--install",
      ],
      {
        cwd,
        env: {
          ...process.env,
          PATH: `${fakeBin}${delimiter}${process.env.PATH ?? ""}`,
        },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const stdoutPromise = new Response(child.stdout).text();
    const stderrPromise = new Response(child.stderr).text();
    const [exitCode, stdout, stderr] = await Promise.all([
      child.exited,
      stdoutPromise,
      stderrPromise,
    ]);

    expect(exitCode).not.toBe(0);
    expect(`${stdout}\n${stderr}`).toContain("synthetic install failure");
    expect(await Bun.file(join(cwd, "failing-app/package.json")).exists()).toBe(
      true,
    );
  });
});
