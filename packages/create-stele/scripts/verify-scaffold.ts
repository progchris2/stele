import { spawnSync } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import cli from "../package.json";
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

// Hold a generated module during acquisition. The generated signal listener
// runs before this fixture's listener releases the resource.
async function verifyStartupSignals(appRoot: string) {
  const file = join(appRoot, "src/modules/hello/hello.service.ts");
  const original = await readFile(file, "utf8");
  const anchor = "extends Service {";
  if (!original.includes(anchor))
    throw new Error("Missing module resource fixture point");
  try {
    for (const signal of ["SIGTERM", "SIGINT"] as const) {
      await writeFile(
        file,
        original.replace(
          anchor,
          `${anchor}
        override start() {
          return new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error("Missing signal")), 5000);
            process.once("${signal}", () => { clearTimeout(timer); resolve(); });
            console.log("acquiring");
          });
        }
        override async stop() { console.log("released"); }
      `,
        ),
      );
      const child = Bun.spawn(["bun", "run", "main.ts"], {
        cwd: appRoot,
        stdout: "pipe",
        stderr: "pipe",
      });
      const stderr = new Response(child.stderr).text();
      let output = "";
      let sent = false;
      const timer = setTimeout(() => child.kill("SIGKILL"), 8000);
      try {
        const decoder = new TextDecoder();
        for await (const chunk of child.stdout) {
          output += decoder.decode(chunk, { stream: true });
          if (!sent && output.includes("acquiring")) {
            sent = true;
            child.kill(signal);
          }
        }
        const code = await child.exited;
        if (code !== 0 || !sent || output.trim() !== "acquiring\nreleased") {
          throw new Error(
            `Startup ${signal} failed (${code}): ${output} ${await stderr}`,
          );
        }
      } finally {
        clearTimeout(timer);
        if (child.exitCode === null && child.signalCode === null)
          child.kill("SIGKILL");
        await child.exited;
        await stderr;
      }
    }
    console.log("packed startup SIGTERM and SIGINT passed");
  } finally {
    await writeFile(file, original);
  }
}

async function smokeTemplate(
  workspace: string,
  archivePath: string,
  template: "base" | "module",
  cliBinary?: string,
): Promise<void> {
  const projectName = `${template}-app`;
  if (cliBinary) {
    const args = [
      projectName,
      "--template",
      template,
      "--package-manager",
      "bun",
      "--no-install",
    ];
    run(cliBinary, args, workspace);
    const appRoot = join(workspace, projectName);
    const manifestPath = join(appRoot, "package.json");
    const before = await readFile(manifestPath, "utf8");
    const duplicate = spawnSync(cliBinary, args, {
      cwd: workspace,
      encoding: "utf8",
      timeout: 10_000,
    });
    if (
      duplicate.error ||
      duplicate.signal ||
      duplicate.status === null ||
      duplicate.status === 0
    ) {
      throw new Error(
        "Installed CLI did not reject an existing project normally",
      );
    }
    if ((await readFile(manifestPath, "utf8")) !== before) {
      throw new Error("Installed CLI overwrote the existing project manifest");
    }
    const manifest = JSON.parse(before);
    if (manifest.dependencies["stele-core"] !== cli.stele.coreRange)
      throw new Error("Wrong generated core version");
    // Keep the binary-generated sources intact; only select the unpublished core candidate.
    manifest.dependencies["stele-core"] = `file:${archivePath}`;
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

  run("bun", ["test"], appRoot);
  run("bun", ["run", "routes"], appRoot);
  const api = spawnSync("bun", ["run", "openapi"], {
    cwd: appRoot,
    encoding: "utf8",
    timeout: 10000,
  });
  if (api.status !== 0) throw new Error("OpenAPI export failed: " + api.stderr);
  const contract = JSON.parse(api.stdout);
  if (
    contract.openapi !== "3.1.1" ||
    !contract.paths["/health/ready"].get.responses["503"] ||
    (template === "module" &&
      (!contract.paths["/hello"].get ||
        contract.paths["/hello/{name}"].get.parameters[0].name !== "name"))
  ) {
    throw new Error("Scaffold OpenAPI contract mismatch");
  }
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
  const exitCode = await stopProcess(application, signal).catch(
    (error: unknown) => {
      smokeError ??= error;
      return -1;
    },
  );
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

// Exercise the current example on loopback without replaying the frozen Docker campaign.
async function verifyDeploymentExample(cwd: string) {
  const port = await availablePort();
  let management = await availablePort();
  while (port === management) management = await availablePort();
  const businessUrl = "http://127.0.0.1:" + port;
  const managementUrl = "http://127.0.0.1:" + management;
  const child = Bun.spawn(["bun", join(cwd, "main.js")], {
    cwd,
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      NODE_ENV: "production",
      PORT: String(port),
      MANAGEMENT_PORT: String(management),
      RELEASE: "A",
      DEPENDENCY: "good",
      OPS_FIXTURE: "1",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdout = new Response(child.stdout).text();
  const stderr = new Response(child.stderr).text();
  const expectStatus = (expected: number) => async (response: Response) => {
    await response.text();
    if (response.status !== expected)
      throw new Error("Unexpected status " + response.status);
  };
  try {
    await waitForResponse(managementUrl + "/health/ready", expectStatus(200));
    await waitForResponse(businessUrl + "/hello", async (response) => {
      if (((await response.json()) as { release?: string }).release !== "A")
        throw new Error("Wrong release");
    });
    const slow = fetch(businessUrl + "/fixture/slow", {
      signal: AbortSignal.timeout(8000),
    });
    void slow.catch(() => {});
    await waitForResponse(
      managementUrl + "/fixture/state",
      async (response) => {
        if (!((await response.json()) as { entered?: boolean }).entered)
          throw new Error("Waiting for the slow request");
      },
    );
    const exit = stopProcess(child, "SIGTERM");
    void exit.catch(() => {});
    await waitForResponse(managementUrl + "/health/ready", expectStatus(503));
    await waitForResponse(managementUrl + "/health/live", expectStatus(200));
    const resume = await fetch(managementUrl + "/fixture/release", {
      method: "POST",
      signal: AbortSignal.timeout(1000),
    });
    await expectStatus(200)(resume);
    const result = (await (await slow).json()) as { resourceAlive?: boolean };
    if (!result.resourceAlive || (await exit) !== 0)
      throw new Error("Business drain failed");
    const log = await stdout;
    const sequence = [
      "withdrawn",
      "slow-handler-settled",
      "resource-stopped",
      "management-stopping",
      "management-stopped",
    ];
    let previous = -1;
    for (const event of sequence) {
      const current = log.indexOf('"' + event + '"');
      if (current <= previous)
        throw new Error("Missing or out-of-order event " + event);
      previous = current;
    }
    console.log(
      "Packed deployment example: withdrawal, drain and cleanup passed",
    );
  } catch (error) {
    if (child.exitCode === null && child.signalCode === null)
      child.kill("SIGKILL");
    await child.exited;
    throw new Error(
      "Deployment example failed\n" + (await stdout) + "\n" + (await stderr),
      { cause: error },
    );
  }
}

const workspace = await mkdtemp(join(tmpdir(), "create-stele-smoke-"));
try {
  const stage = process.env.STELE_CANDIDATE_DIR;
  if (stage) {
    const file = (await readdir(stage)).find(
      (name) => name.startsWith("stele-core-") && name.endsWith(".tgz"),
    );
    if (!file) throw new Error("Missing verified core archive");
    await copyFile(join(stage, file), join(workspace, file));
  } else {
    run(
      "bun",
      ["pm", "pack", "--destination", workspace, "--ignore-scripts", "--quiet"],
      coreRoot,
    );
  }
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
    run(
      "bun",
      [
        "pm",
        "pack",
        "--destination",
        cliArchives,
        "--ignore-scripts",
        "--quiet",
      ],
      packageRoot,
    );
    const cliArchiveName = (await readdir(cliArchives)).find((file) =>
      file.endsWith(".tgz"),
    );
    if (!cliArchiveName) throw new Error("CLI archive was not created");
    cliArchive = join(cliArchives, cliArchiveName);
    const listing = spawnSync("tar", ["-tzf", cliArchive], {
      encoding: "utf8",
      timeout: 10_000,
    });
    if (listing.error || listing.status !== 0)
      throw new Error("Cannot inspect CLI archive");
    const files = listing.stdout.split("\n");
    for (const required of [
      "package/package.json",
      "package/bin/create-stele.ts",
      "package/src/cli.ts",
      "package/src/extensions.ts",
      "package/README.md",
      "package/LICENSE",
    ]) {
      if (!files.includes(required))
        throw new Error(`CLI archive is missing ${required}`);
    }
    if (
      files.some((file) => /\/(?:__tests__|scripts|node_modules)\//.test(file))
    ) {
      throw new Error("CLI archive contains development files");
    }
    await writeFile(
      join(consumer, "package.json"),
      JSON.stringify({
        name: "stele-cli-consumer",
        private: true,
        type: "module",
        dependencies: { "create-stele": `file:${cliArchive}` },
      }),
    );
    run("bun", ["install"], consumer);
    run("bun", ["install", "--frozen-lockfile"], consumer);
    cliBinary = join(consumer, "node_modules/.bin/create-stele");
    for (const [option, expected] of [
      ["--version", cli.version],
      ["--help", "--template"],
      ["--help", "--with"],
    ] as const) {
      const result = spawnSync(cliBinary, [option], {
        cwd: consumer,
        encoding: "utf8",
        timeout: 5000,
      });
      if (
        result.status !== 0 ||
        (option === "--version"
          ? result.stdout.trim() !== expected
          : !result.stdout.includes(expected))
      )
        throw new Error("Broken CLI " + option);
    }
  }
  await smokeTemplate(workspace, archivePath, "base", cliBinary);
  await smokeTemplate(workspace, archivePath, "module", cliBinary);
  console.log(
    `${cliBinary ? "installed CLI binary" : "source scaffolder"}: base and module smoke passed`,
  );
  if (cliArchive) {
    const evidenceIndex = process.argv.indexOf("--evidence");
    const evidencePath =
      evidenceIndex < 0 ? undefined : process.argv[evidenceIndex + 1];
    if (
      evidenceIndex >= 0 &&
      (!evidencePath || evidencePath.startsWith("--"))
    ) {
      throw new Error("--evidence requires a JSON output path");
    }
    await verifyStartupSignals(join(workspace, "module-app"));
    await qualifyTraffic(
      join(workspace, "module-app"),
      [archivePath, cliArchive],
      evidencePath,
    );
    const example = join(workspace, "module-app", "ops-01");
    await mkdir(example);
    for (const file of ["main.ts", "lifecycle.ts"]) {
      await copyFile(
        join(packageRoot, "examples", "ops-01", file),
        join(example, file),
      );
    }
    run("bun", ["run", "typecheck"], join(workspace, "module-app"));
    run(
      "bun",
      ["build", join(example, "main.ts"), "--target=bun", "--outfile=main.js"],
      example,
    );
    const bundle = await readFile(join(example, "main.js"), "utf8");
    if (!bundle.includes("management-stopping"))
      throw new Error("Missing deployment entry point");
    await verifyDeploymentExample(example);
    if (stage) {
      await copyFile(cliArchive, join(stage, basename(cliArchive)));
      await mkdir(join(stage, "pilot"));
      await copyFile(join(example, "main.js"), join(stage, "pilot", "main.js"));
      await copyFile(
        join(packageRoot, "examples/ops-01/Dockerfile"),
        join(stage, "pilot", "Dockerfile"),
      );
    }
  }
} finally {
  await rm(workspace, { recursive: true, force: true });
}
