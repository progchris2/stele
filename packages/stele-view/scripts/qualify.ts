import { packTooling } from "../../core/scripts/tooling-archives";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import cli from "../../create-stele/package.json";
import core from "../../core/package.json";
import view from "../package.json";
import { TwigRuntime } from "./prepare";

class Qualification {
  private readonly root = resolve(import.meta.dir, "../../..");
  private readonly clients = [
    "twig",
    "inertia-vue",
    "inertia-react",
    "inertia-svelte",
  ];
  constructor(private readonly dir: string) {}

  private run(cwd: string, executable: string, ...args: string[]) {
    execFileSync(executable, args, { cwd, stdio: "inherit", timeout: 180_000 });
  }

  private pack(dir: string, name: string, version: string) {
    this.run(
      join(this.root, "packages", dir),
      process.execPath,
      "pm",
      "pack",
      "--ignore-scripts",
      "--quiet",
      "--destination",
      this.dir,
    );
    return join(this.dir, name + "-" + version + ".tgz");
  }

  async verify() {
    await TwigRuntime.prepare();
    const archive = this.pack("stele-view", view.name, view.version);
    const listing = execFileSync("tar", ["-tzf", archive], {
      encoding: "utf8",
    }).split("\n");
    for (const path of [
      ...Object.values(view.exports).map((s) => s.slice(2)),
      "LICENSE-TWING",
      "runtime/twing.cjs",
      "runtime/twing.d.cts",
      "README.md",
    ])
      assert.ok(listing.includes("package/" + path), "Missing " + path);
    assert.ok(
      !listing.some((path) => /\/(tests|scripts|node_modules)\//.test(path)),
    );
    const framework = this.pack("core", core.name, core.version);
    const overrides = packTooling(this.dir);
    const generator = this.pack("create-stele", cli.name, cli.version);
    const cliDir = join(this.dir, "cli");
    await mkdir(cliDir);
    await writeFile(
      join(cliDir, "package.json"),
      JSON.stringify({
        name: "local-cli",
        private: true,
        dependencies: { "create-stele": "file:" + generator },
      }),
    );
    this.run(cliDir, process.execPath, "install", "--ignore-scripts");

    for (const kind of this.clients) {
      const name = "demo-" + kind;
      const app = join(this.dir, name);
      this.run(
        this.dir,
        join(cliDir, "node_modules/.bin/create-stele"),
        name,
        "--template",
        kind,
        "--package-manager",
        "bun",
        "--no-install",
      );
      const pkgPath = join(app, "package.json");
      const pkg = await Bun.file(pkgPath).json();
      assert.equal(pkg.dependencies["stele-view"], cli.stele.viewRange);
      assert.ok(
        Bun.semver.satisfies(view.version, cli.stele.viewRange),
        "Unsupported view version",
      );
      assert.ok(
        Bun.semver.satisfies(core.version, view.peerDependencies["stele-core"]),
        "Unsupported core version",
      );
      pkg.dependencies["stele-core"] = "file:" + framework;
      pkg.overrides = overrides;
      pkg.dependencies["stele-view"] = "file:" + archive;
      await writeFile(pkgPath, JSON.stringify(pkg, null, 2));
      this.run(app, process.execPath, "install", "--ignore-scripts");
      await copyFile(
        join(import.meta.dir, "consumer.fixture.txt"),
        join(app, "contracts.ts"),
      );
      this.run(app, process.execPath, "run", "typecheck");
      this.run(app, process.execPath, "run", "build");
      this.run(app, process.execPath, "test");
      this.run(app, process.execPath, "audit");
      await copyFile(
        join(import.meta.dir, "pilot.mjs"),
        join(app, "pilot.mjs"),
      );
      this.run(
        app,
        process.execPath,
        "pilot.mjs",
        kind,
        ...(Bun.argv.includes("--bench") ? ["--bench"] : []),
      );
    }
    if (Bun.argv.includes("--browser"))
      this.run(
        this.dir,
        "node",
        join(import.meta.dir, "browser.mjs"),
        this.dir,
        ...this.clients,
      );

    const stage =
      process.env.STELE_CANDIDATE_DIR ?? join(this.root, "dist", "view");
    await mkdir(stage, { recursive: true });
    await copyFile(
      archive,
      join(stage, view.name + "-" + view.version + ".tgz"),
    );
    console.log("Stele View archive and four isolated applications verified.");
  }
}

const dir = await mkdtemp(join(tmpdir(), "stele-web-"));
try {
  await new Qualification(dir).verify();
} finally {
  if (Bun.argv.includes("--keep")) console.log("Generated projects:", dir);
  else await rm(dir, { recursive: true, force: true });
}
