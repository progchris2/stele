import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { LoadProfile } from "./pilot-measure";
import { Distribution, image, loadPilots } from "./pilot-runtime";
import { BenchmarkReport, history } from "./benchmark-report";

const root = resolve(import.meta.dir, "../../..");

const docker = ["--context", "orbstack"];
const limits = [
  "--platform=linux/arm64",
  "--cap-drop=ALL",
  "--security-opt=no-new-privileges",
];
const resources = ["--cpus=4", "--memory=4g"];
const redisResources = ["--cpus=1", "--memory=256m"];

class Benchmark {
  private readonly control = new AbortController();
  private readonly abort = () => this.control.abort();
  private readonly id = new Date().toISOString().replaceAll(":", "-");
  private readonly directory = join(history, this.id);
  private readonly tag = "stele-bench:" + randomUUID();
  private readonly label = "--label=stele.benchmark=" + this.id;

  constructor(
    private readonly profile: string,
    private readonly runs: number,
    private readonly seconds: number,
  ) {}
  private docker(...args: string[]) {
    return execFileSync("docker", [...docker, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
    }).trim();
  }
  private async prepare(stage: string) {
    const { checksums } = await new Distribution(stage).build(loadPilots);
    const context = join(stage, "image");
    const packages = join(context, "packages/core");
    await mkdir(join(packages, "scripts"), { recursive: true });
    for (const line of checksums.slice(1)) {
      const file = line.split("  ")[1]!;
      await copyFile(join(stage, file), join(context, file));
    }
    await writeFile(join(context, "SHA256SUMS"), checksums.join("\n") + "\n");
    for (const file of [
      "package.json",
      ...["load", "measure", "runtime", "scenarios"].map(
        (name) => "scripts/pilot-" + name + ".ts",
      ),
    ])
      await copyFile(join(root, "packages/core", file), join(packages, file));
    await copyFile(
      join(root, "pilots/benchmark.Dockerfile"),
      join(context, "Dockerfile"),
    );
    const file = join(stage, "image-id");
    this.docker(
      "build",
      "--platform=linux/arm64",
      "--tag",
      this.tag,
      "--iidfile",
      file,
      "--progress=plain",
      context,
    );
    const runner = (await Bun.file(file).text()).trim();
    assert.match(runner, /^sha256:[a-f0-9]{64}$/);
    return runner;
  }
  private async trial(runner: string, index: number) {
    const redis = this.docker(
      "run",
      "-d",
      this.label,
      ...limits,
      ...redisResources,
      "--network=none",
      "--user=redis",
      "--tmpfs=/data:rw,noexec,nosuid,size=32m",
      image,
      "redis-server",
      "--bind",
      "127.0.0.1",
      "--save",
      "",
      "--appendonly",
      "no",
    );
    try {
      const args =
        this.profile === "load"
          ? ["--smoke"]
          : this.profile === "soak"
            ? ["--soak", "--seconds=" + this.seconds]
            : [];
      const container = this.docker(
        "create",
        this.label,
        ...limits,
        ...resources,
        "--network=container:" + redis,
        "--volume=/data",
        runner,
        ...args,
      );
      try {
        this.control.signal.throwIfAborted();
        const child = Bun.spawn(
          ["docker", ...docker, "start", "-a", container],
          {
            stdout: "inherit",
            stderr: "inherit",
            signal: this.control.signal,
          },
        );
        const status = await child.exited;
        this.control.signal.throwIfAborted();
        const source = new LoadProfile(args).name;
        this.docker(
          "cp",
          container + ":/work/dist/pilots/" + source + "-queue.json",
          join(this.directory, "trial-" + index + ".json"),
        );
        if (status !== 0) process.exitCode = 1;
      } finally {
        this.docker("rm", "-fv", container);
      }
    } finally {
      this.docker("rm", "-fv", redis);
    }
  }
  async run() {
    let runner: string | undefined;
    const stage = await mkdtemp(join(tmpdir(), "stele-bench-"));
    process.on("SIGTERM", this.abort);
    process.on("SIGINT", this.abort);
    try {
      const system = this.docker(
        "info",
        "--format",
        "{{.OSType}} {{.Architecture}} {{.NCPU}} {{.MemTotal}}",
      );
      const [os, arch, cpu, memory] = system.split(" ");
      assert.ok(
        os === "linux" &&
          arch === "aarch64" &&
          Number(cpu) >= 4 &&
          Number(memory) >= 5 * 2 ** 30,
        "OrbStack requires Linux ARM64, 4 CPUs and 5 GiB RAM",
      );
      runner = await this.prepare(stage);
      await mkdir(history, { recursive: true });
      await mkdir(this.directory);
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
      const metadata = {
        id: this.id,
        commit: git("rev-parse", "HEAD"),
        dirty: !!git("status", "--porcelain"),
        runner,
        system,
        resources,
        redisResources,
        redis: image,
        profile: this.profile,
        runs: this.runs,
        ...(this.profile === "soak" && { seconds: this.seconds }),
      };
      await writeFile(
        join(this.directory, "metadata.json"),
        JSON.stringify(metadata, null, 2) + "\n",
      );
      console.log("Benchmarks", this.directory);
      for (let i = 1; i <= this.runs; i++) {
        this.control.signal.throwIfAborted();
        console.log(this.profile, i + "/" + this.runs);
        await this.trial(runner, i);
      }
      await (await BenchmarkReport.open(this.id)).save();
    } finally {
      process.off("SIGTERM", this.abort);
      process.off("SIGINT", this.abort);
      await rm(stage, { recursive: true, force: true });
      if (runner) this.docker("image", "rm", this.tag);
    }
  }
}

const [profile, ...args] = process.argv.slice(2);
if (profile === "report" || profile === "compare") {
  await BenchmarkReport.show(profile === "compare", args);
} else {
  assert.ok(profile && ["load", "stress", "soak"].includes(profile));
  let runs = 3,
    seconds = 600;
  for (const arg of args) {
    if (/^--runs=([1-9]|10)$/.test(arg)) runs = Number(arg.slice(7));
    else if (profile === "soak" && /^--seconds=\d+$/.test(arg))
      seconds = Number(arg.slice(10));
    else throw new Error("Invalid option " + arg);
  }
  assert.ok(seconds >= 60 && seconds <= 3600);
  await new Benchmark(profile, runs, seconds).run();
}
