import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Distribution, output } from "./pilot-runtime";
import { AtlasProfile } from "./atlas-profile";

class AtlasBenchmark {
  private readonly tag = "stele-atlas:" + randomUUID();
  private readonly context = ["--context", "orbstack"];
  private readonly limits = [
    "--platform=linux/arm64",
    "--network=none",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--cpus=1",
    "--memory=240m",
    "--memory-swap=240m",
  ];
  private readonly control = new AbortController();
  private readonly cancel = () => this.control.abort();

  constructor(private readonly args: string[]) {
    new AtlasProfile(args);
  }

  private docker(...args: string[]) {
    return execFileSync("docker", [...this.context, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
    }).trim();
  }

  private async build(stage: string) {
    const { archives, checksums } = await new Distribution(stage).build([
      "atlas",
    ]);
    const context = join(stage, "image");
    const scripts = join(context, "packages/core/scripts");
    await mkdir(scripts, { recursive: true });
    const atlas = archives[1]!;
    await copyFile(join(stage, atlas), join(context, atlas));
    await copyFile(
      join(import.meta.dir, "../../../pilots/atlas.Dockerfile"),
      join(context, "Dockerfile"),
    );
    await copyFile(
      join(import.meta.dir, "../package.json"),
      join(scripts, "../package.json"),
    );
    for (const file of [
      "atlas-load.ts",
      "atlas-profile.ts",
      "pilot-runtime.ts",
      "pilot-measure.ts",
    ])
      await copyFile(join(import.meta.dir, file), join(scripts, file));
    const runner = this.docker(
      "build",
      "--platform=linux/arm64",
      "--quiet",
      "--tag",
      this.tag,
      context,
    );
    assert.match(runner, /^sha256:[a-f0-9]{64}$/);
    return { runner, checksums };
  }

  async run() {
    const stage = await mkdtemp(join(tmpdir(), "stele-atlas-"));
    const started = new Date().toISOString();
    process.on("SIGINT", this.cancel);
    process.on("SIGTERM", this.cancel);
    try {
      const image = await this.build(stage);
      try {
        this.control.signal.throwIfAborted();
        const container = this.docker(
          "create",
          ...this.limits,
          image.runner,
          ...this.args,
        );
        try {
          const child = Bun.spawn(
            ["docker", ...this.context, "start", "-a", container],
            {
              stdout: "pipe",
              stderr: "inherit",
              signal: this.control.signal,
            },
          );
          const [data, status] = await Promise.all([
            new Response(child.stdout).text(),
            child.exited,
          ]);
          this.control.signal.throwIfAborted();
          assert.equal(status, 0, "Atlas benchmark failed");
          const result = JSON.parse(data);
          const directory = join(output, "../atlas");
          await mkdir(directory, { recursive: true });
          const path = join(directory, started.replaceAll(":", "-") + ".json");
          const evidence = {
            started,
            finished: new Date().toISOString(),
            ...image,
            resources: this.limits,
            ...result,
          };
          await writeFile(path, JSON.stringify(evidence, null, 2) + "\n");
          console.log(path);
          if (result.failures.length) process.exitCode = 1;
        } finally {
          this.docker("rm", "-fv", container);
        }
      } finally {
        this.docker("image", "rm", this.tag);
      }
    } finally {
      process.off("SIGTERM", this.cancel);
      process.off("SIGINT", this.cancel);
      await rm(stage, { recursive: true, force: true });
    }
  }
}

await new AtlasBenchmark(process.argv.slice(2)).run();
