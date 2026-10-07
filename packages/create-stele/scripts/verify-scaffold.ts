import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { scaffold } from "../src/scaffold";
import { qualifyTraffic } from "./qualify-traffic";

const packageRoot = resolve(import.meta.dir, "..");
const repositoryRoot = resolve(packageRoot, "../..");
const coreRoot = join(repositoryRoot, "packages/core");

function run(command: string, args: string[], cwd: string): void {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    stdio: "inherit",
    timeout: 60_000,
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed with exit code ${result.status}`,
    );
  }
}

async function availablePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("Failed to allocate an HTTP port"));
        return;
      }
      server.close((error) => {
        if (error) reject(error);
        else resolvePort(address.port);
      });
    });
  });
}

async function waitForResponse(
  url: string,
  verify: (response: Response) => Promise<void>,
): Promise<void> {
  const deadline = Date.now() + 5_000;
  let lastError: unknown;

  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1_000) });
      await verify(response);
      return;
    } catch (error) {
      lastError = error;
      await Bun.sleep(50);
    }
  }

  throw new Error(`Timed out waiting for ${url}`, { cause: lastError });
}

async function stopProcess(
  process: ReturnType<typeof Bun.spawn>,
  signal: "SIGTERM" | "SIGINT",
) {
  process.kill(signal);
  const outcome = await Promise.race([
    process.exited.then((exitCode) => ({ completed: true as const, exitCode })),
    Bun.sleep(5_000).then(() => ({ completed: false as const })),
  ]);

  if (outcome.completed) {
    return outcome.exitCode;
  }

  process.kill("SIGKILL");
  await process.exited;
  throw new Error(`Generated application did not stop after ${signal}`);
}

async function smokeTemplate(
  workspace: string,
  archivePath: string,
  template: "base" | "module",
  cliBinary?: string,
): Promise<void> {
  const projectName = `${template}-app`;
  if (cliBinary) {
    const args = [projectName, "--template", template, "--package-manager", "bun", "--no-install"];
    run(cliBinary, args, workspace);
    const appRoot = join(workspace, projectName);
    const manifestPath = join(appRoot, "package.json");
    const before = await readFile(manifestPath, "utf8");
    const duplicate = spawnSync(cliBinary, args, { cwd: workspace, encoding: "utf8", timeout: 10_000 });
    if (duplicate.error || duplicate.signal || duplicate.status === null || duplicate.status === 0) {
      throw new Error("Installed CLI did not reject an existing project normally");
    }
    if (await readFile(manifestPath, "utf8") !== before) {
      throw new Error("Installed CLI overwrote the existing project manifest");
    }
    const manifest = JSON.parse(before);
    // Keep the binary-generated sources intact; only select the unpublished core candidate.
    manifest.dependencies["@stele/core"] = `file:${archivePath}`;
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    run("bun", ["install"], appRoot);
    run("bun", ["install", "--frozen-lockfile"], appRoot);
  } else {
    await scaffold(
      {
        projectName,
        template,
        pkgManager: "bun",
        install: true,
        coreDependency: `file:${archivePath}`,
        onStep: (message) => console.log(`[${template}] ${message}`),
      },
      { cwd: workspace },
    );
  }

  const appRoot = join(workspace, projectName);
  const port = await availablePort();
  await writeFile(
    join(appRoot, ".env"),
    `HOST=127.0.0.1\nPORT=${port}\nMETRICS_PORT=0\nNO_COLOR=1\n`,
  );
  run("bun", ["run", "typecheck"], appRoot);

  const application = Bun.spawn(["bun", "run", "main.ts"], {
    cwd: appRoot,
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdoutPromise = new Response(application.stdout).text();
  const stderrPromise = new Response(application.stderr).text();
  let smokeError: unknown;

  try {
    if (template === "base") {
      await waitForResponse(
        `http://127.0.0.1:${port}/health/ready`,
        async (response) => {
          if (response.status !== 200) {
            throw new Error(`Unexpected readiness status ${response.status}`);
          }
          const body = (await response.json()) as { status?: string };
          if (body.status !== "ok") {
            throw new Error("Unexpected readiness payload");
          }
        },
      );
    } else {
      await waitForResponse(
        `http://127.0.0.1:${port}/hello/Stele`,
        async (response) => {
          if (response.status !== 200) {
            throw new Error(`Unexpected hello status ${response.status}`);
          }
          const body = (await response.json()) as { message?: string };
          if (body.message !== "Hello, Stele!") {
            throw new Error("Unexpected hello payload");
          }
        },
      );
    }
  } catch (error) {
    smokeError = error;
  }

  const signal = template === "base" ? "SIGTERM" : "SIGINT";
  const exitCode = await stopProcess(application, signal).catch((error: unknown) => {
    smokeError ??= error;
    return -1;
  });
  const [stdout, stderr] = await Promise.all([stdoutPromise, stderrPromise]);

  if (smokeError) {
    throw new Error(
      `${template} template smoke failed\nstdout:\n${stdout}\nstderr:\n${stderr}`,
      { cause: smokeError },
    );
  }
  if (exitCode !== 0) {
    throw new Error(
      `${template} template exited with ${exitCode}\nstdout:\n${stdout}\nstderr:\n${stderr}`,
    );
  }
}

const workspace = await mkdtemp(join(tmpdir(), "create-stele-smoke-"));
try {
  run(
    "bun",
    [
      "pm",
      "pack",
      "--destination",
      workspace,
      "--ignore-scripts",
      "--quiet",
    ],
    coreRoot,
  );
  const archiveName = (await readdir(workspace)).find((file) =>
    file.endsWith(".tgz"),
  );
  if (!archiveName) {
    throw new Error("Core package archive was not created");
  }
  const archivePath = join(workspace, archiveName);

  let cliBinary: string | undefined;
  let cliArchive: string | undefined;
  if (process.argv.includes("--packed-cli")) {
    const cliArchives = join(workspace, "cli-archives");
    const consumer = join(workspace, "cli-consumer");
    await mkdir(cliArchives);
    await mkdir(consumer);
    run("bun", ["pm", "pack", "--destination", cliArchives, "--ignore-scripts", "--quiet"], packageRoot);
    const cliArchiveName = (await readdir(cliArchives)).find((file) => file.endsWith(".tgz"));
    if (!cliArchiveName) throw new Error("CLI archive was not created");
    cliArchive = join(cliArchives, cliArchiveName);
    const listing = spawnSync("tar", ["-tzf", cliArchive], { encoding: "utf8", timeout: 10_000 });
    if (listing.error || listing.status !== 0) throw new Error("Cannot inspect CLI archive");
    const files = listing.stdout.split("\n");
    for (const required of ["package/package.json", "package/bin/create-stele.ts", "package/src/cli.ts", "package/README.md", "package/LICENSE"]) {
      if (!files.includes(required)) throw new Error(`CLI archive is missing ${required}`);
    }
    if (files.some((file) => /\/(?:__tests__|scripts|node_modules)\//.test(file))) {
      throw new Error("CLI archive contains development files");
    }
    await writeFile(join(consumer, "package.json"), JSON.stringify({
      name: "stele-cli-consumer", private: true, type: "module",
      dependencies: { "create-stele": `file:${cliArchive}` },
    }));
    run("bun", ["install"], consumer);
    run("bun", ["install", "--frozen-lockfile"], consumer);
    cliBinary = join(consumer, "node_modules/.bin/create-stele");
  }
  await smokeTemplate(workspace, archivePath, "base", cliBinary);
  await smokeTemplate(workspace, archivePath, "module", cliBinary);
  console.log(`${cliBinary ? "installed CLI binary" : "source scaffolder"}: base and module smoke passed`);
  if (cliArchive) {
    const evidenceIndex = process.argv.indexOf("--evidence");
    const evidencePath = evidenceIndex < 0 ? undefined : process.argv[evidenceIndex + 1];
    if (evidenceIndex >= 0 && (!evidencePath || evidencePath.startsWith("--"))) {
      throw new Error("--evidence requires a JSON output path");
    }
    await qualifyTraffic(join(workspace, "module-app"), [archivePath, cliArchive], evidencePath);
    run("bun", ["run", "typecheck"], join(workspace, "module-app"));
  }
} finally {
  await rm(workspace, { recursive: true, force: true });
}
