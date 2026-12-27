// Called only with the disposable stele_users catalogs from verify-persistence.sh.
import { SQL } from "bun";
import assert from "node:assert/strict";
import {
  cp,
  mkdtemp,
  readdir,
  realpath,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";

type Backend = "postgres" | "mysql" | "mongodb";
type Server = { cwd: string; env: NodeJS.ProcessEnv };
const manual = "migration:cleanup --json --all --all-dialects --purge-expired";
const schedule = "migration:schedule --json ";
const namespace = "users-api";

async function cli(
  { cwd, env }: Server,
  command: string,
  expected = 0,
  whileConfirming?: () => Promise<"yes" | "no">,
) {
  const child = Bun.spawn(
    [
      process.execPath,
      "--no-env-file",
      join(cwd, "node_modules/stele-core/bin/stele.ts"),
      ...command.split(" "),
    ],
    {
      cwd,
      env,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      timeout: 30000,
      killSignal: "SIGKILL",
    },
  );
  const output = new Response(child.stdout).text();
  let errors = "";
  try {
    if (!whileConfirming) child.stdin.end();
    for await (const chunk of child.stderr) {
      errors += Buffer.from(chunk).toString();
      if (whileConfirming && errors.includes("[y/N]")) {
        const answer = await whileConfirming();
        whileConfirming = undefined;
        child.stdin.write(answer + "\n");
        child.stdin.end();
      }
    }
    const [exit, text] = await Promise.all([child.exited, output]);
    for (const [stream, value] of [
      ["stdout", text],
      ["stderr", errors],
    ] as const) {
      const match = /private-|stele_users|stele_test|:\/\//.exec(value);
      if (match)
        throw new Error(
          "Sensitive output from " +
            command +
            " on " +
            stream +
            " (exit " +
            exit +
            ", signal " +
            child.signalCode +
            ", " +
            (match[0].endsWith("://") ? "URL" : "fixture value") +
            ")",
        );
    }
    assert.equal(exit, expected, command + " failed: " + errors);
    assert.ok(!whileConfirming, "Missing interactive cleanup confirmation");
    return expected ? errors : JSON.parse(text);
  } finally {
    if (child.exitCode === null) {
      child.kill("SIGKILL");
      await child.exited;
    }
  }
}

async function mongoClient(source: string, url: string) {
  const require = createRequire(join(source, "package.json"));
  const { MongoAdapter } = await import(require.resolve("stele-mongodb"));
  return MongoAdapter.connect(url);
}

// Kill the actual CLI between two filesystem mutations. A synchronous marker
// distinguishes this deliberate crash from a timeout or a startup failure.
async function interruptPurge({ cwd, env }: Server, files: string[]) {
  const core = await realpath(join(cwd, "node_modules/stele-core"));
  const cli = createRequire(join(core, "package.json")).resolve("@progchris/stele-cli");
  const migrations = createRequire(cli).resolve("stele-migrations/project");
  const preload = join(cwd, "interrupt-purge.ts");
  await writeFile(
    preload,
    `import { existsSync, writeSync } from "node:fs";
     import { Project } from ${JSON.stringify(migrations)};
     const files = ${JSON.stringify(files)};
     const path = Project.prototype.path;
     Project.prototype.path = function (file) {
       const result = path.call(this, file);
       const left = files.filter(name => existsSync(name)).length;
       if (left > 0 && left < files.length) {
         writeSync(2, "Interrupted partial purge");
         process.kill(process.pid, "SIGKILL");
       }
       return result;
     };`,
  );
  const child = Bun.spawnSync(
    [
      process.execPath,
      "--no-env-file",
      "--preload",
      preload,
      join(core, "bin/stele.ts"),
      "migration:schedule",
      "--once",
      "--json",
    ],
    {
      cwd,
      env,
      timeout: 30000,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  assert.equal(child.signalCode, "SIGKILL",
    "Expected partial purge interruption, got exit " + child.exitCode +
    " (" + child.stderr.toString().slice(-800) + ")");
  assert.ok(child.stderr.toString().includes("Interrupted partial purge"));
  const remaining = await Promise.all(
    files.map((file) => Bun.file(file).exists()),
  );
  assert.ok(remaining.includes(true) && remaining.includes(false));
}

async function expireMongoLease(server: Server, url: string) {
  assert.equal((await cli(server, schedule + "--once")).status, "busy");
  const client = await mongoClient(server.cwd, url);
  try {
    const leases = client.db().collection("stele_cleanup_schedule");
    const active = await leases.find({ owner: { $type: "string" } }).toArray();
    assert.equal(active.length, 1);
    const { _id, owner } = active[0];
    const expiry = await leases.updateOne(
      { _id, owner },
      { $set: { expiresAt: new Date(0) } },
      { writeConcern: { w: "majority" } },
    );
    assert.equal(expiry.modifiedCount, 1);
  } finally {
    await client.close();
  }
}

async function inventory(cwd: string) {
  const root = join(cwd, ".stele/baselines");
  const names = await readdir(root, { recursive: true, encoding: "utf8" });
  const hashes: Record<string, string> = {};
  for (const name of names.sort()) {
    const file = Bun.file(join(root, name));
    if (await file.exists())
      hashes[name] = Bun.SHA256.hash(await file.arrayBuffer(), "hex");
  }
  return hashes;
}

async function verifyLostLease(a: Server, b: Server, url: string) {
  const client = await mongoClient(a.cwd, url);
  try {
    const leases = client.db().collection("stele_cleanup_schedule");
    const owner = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + 120_000);
    // Replace the active owner while A is awaiting confirmation. Answering
    // yes exercises the final ownership check before any files are removed.
    const failure = await cli(a, manual, 1, async () => {
      const active = await leases
        .find({
          owner: { $type: "string" },
          $expr: { $gt: ["$expiresAt", "$$NOW"] },
        })
        .toArray();
      assert.equal(active.length, 1);
      const previous = active[0];
      const transfer = await leases.updateOne(
        { _id: previous._id, owner: previous.owner },
        { $set: { owner, expiresAt } },
        { writeConcern: { w: "majority" } },
      );
      assert.equal(transfer.modifiedCount, 1);
      return "yes";
    });
    assert.match(
      failure,
      /Distributed cleanup coordination failed \(mongodb\)/,
    );
    const successor = await leases.findOne({ owner });
    assert.ok(successor, "The former owner released its successor's lease");
    assert.deepEqual(successor.expiresAt, expiresAt);
    assert.equal((await cli(b, schedule + "--once")).status, "busy");
    // Let the normal concurrent run below prove recovery without a timed wait.
    const expiry = await leases.updateOne(
      { _id: successor._id, owner },
      { $set: { expiresAt: new Date(0) } },
      { writeConcern: { w: "majority" } },
    );
    assert.equal(expiry.modifiedCount, 1);
  } finally {
    await client.close();
  }
}

// Compare catalog names before the first write without relying on any
// implementation-specific name for the coordination table or collection.
async function catalog(source: string, backend: Backend, url: string) {
  if (backend === "mongodb") {
    const client = await mongoClient(source, url);
    try {
      const items = await client
        .db()
        .listCollections({}, { nameOnly: true })
        .toArray();
      return items.map((item: { name: string }) => item.name).sort();
    } finally {
      await client.close();
    }
  }
  const db = new SQL(url);
  try {
    const rows =
      backend === "postgres"
        ? await db`SELECT table_name AS name FROM information_schema.tables WHERE table_schema=current_schema()`
        : await db`SELECT table_name AS name FROM information_schema.tables WHERE table_schema=DATABASE()`;
    return rows.map((row: { name: string }) => row.name).sort();
  } finally {
    await db.close();
  }
}

export async function verifyDistributedSchedule(
  source: string,
  urls: Record<Backend, string>,
  purgeFiles: string[],
  protectedFiles: string[],
) {
  const settings = await import(
    pathToFileURL(join(source, "stele.config.ts")).href
  );
  // Copy real histories, not the scheduler's state. Only the installed packages
  // are shared between the two independent application roots.
  async function server(env: NodeJS.ProcessEnv, lock: object): Promise<Server> {
    const cwd = await mkdtemp(join(dirname(source), "server-"));
    for (const path of [
      "package.json",
      "stele-orm.config.ts",
      "src",
      "migrations",
      ".stele/baselines",
    ])
      await cp(join(source, path), join(cwd, path), { recursive: true });
    await symlink(
      join(source, "node_modules"),
      join(cwd, "node_modules"),
      "dir",
    );
    const config = structuredClone(settings.default);
    config.simulation.comparison.cleanupSchedule.distributedLock = lock;
    await writeFile(
      join(cwd, "stele.config.ts"),
      "export default " + JSON.stringify(config),
    );
    return { cwd, env };
  }
  async function checkFiles({ cwd }: Server, purged: boolean) {
    for (const path of [...protectedFiles, ...purgeFiles]) {
      const copy = Bun.file(join(cwd, relative(source, path)));
      if (purged && purgeFiles.includes(path))
        assert.ok(!(await copy.exists()), "Scheduled purge left a file behind");
      else
        assert.ok(
          (await copy.text()) === (await Bun.file(path).text()),
          "Unexpected history change",
        );
    }
    assert.ok(
      !(await Bun.file(join(cwd, ".stele/scheduler/cleanup.sqlite")).exists()),
      "Unexpected local checkpoint",
    );
  }

  for (const backend of ["postgres", "mysql", "mongodb"] as const) {
    const url = urls[backend];
    const initial = await catalog(source, backend, url);
    for (const scope of ["shared", "per-server"] as const) {
      console.log("Distributed cleanup · " + backend + " · " + scope);
      const shared = scope === "shared";
      const coordination = { namespace, backend, scope };
      const env = {
        // The coordinator URL wins over Bun's implicit database selection.
        PGDATABASE: "invalid_implicit_db",
        MYSQL_DATABASE: "invalid_implicit_db",
        DATABASE_URL: backend === "mysql" ? urls.mysql : urls.postgres,
        MONGODB_URL: urls.mongodb,
      };
      const makeServer = (id: string) =>
        shared
          ? server({ ...env, STELE_SCHEDULER_URL: url }, { namespace })
          : server({ ...env, STELE_SCHEDULER_SERVER_ID: id }, coordination);
      const a = await makeServer("server-a");
      const b = await makeServer("server-b");
      const once = (s: Server) => cli(s, schedule + "--once");
      const status = (s: Server) => cli(s, schedule + "--status");
      for (const s of [a, b]) {
        const due = await status(s);
        assert.equal(due.status, "due");
        assert.deepEqual(due.coordination, coordination);
        assert.equal(due.lastRun, null);
        const plan = await cli(s, schedule + "--dry-run");
        assert.equal(plan.cleanup.summary.purge, 3);
        assert.equal(plan.cleanup.summary.trash, 0);
        const preview = await cli(s, manual + " --dry-run");
        assert.deepEqual(preview.summary, plan.cleanup.summary);
        await checkFiles(s, false);
      }
      if (shared) {
        assert.deepEqual(await catalog(source, backend, url), initial);
        // A dedicated URL must not fall back to the application or local DB.
        const offline = new URL(url);
        offline.port = "1";
        if (backend === "mongodb")
          offline.searchParams.set("serverSelectionTimeoutMS", "500");
        assert.match(
          await cli(
            { ...a, env: { ...env, STELE_SCHEDULER_URL: offline.href } },
            schedule + "--once",
            1,
          ),
          /Distributed cleanup coordination failed/,
        );
      }
      // Ambiguous mixed project in shared mode, missing server ID otherwise.
      assert.match(
        await cli({ ...a, env }, schedule + "--once", 1),
        shared ? /distributedLock\.backend/ : /STELE_SCHEDULER_SERVER_ID/,
      );

      // Hold A's real lock until both operations on B have been rejected.
      await cli(a, manual, 1, async () => {
        assert.equal((await once(b)).status, "busy");
        assert.match(
          await cli(b, manual + " --yes", 1),
          /Another cleanup is running/,
        );
        return "no";
      });
      if (backend === "mongodb" && shared) await verifyLostLease(a, b, url);
      for (const s of [a, b]) {
        assert.equal((await status(s)).status, "due");
        await checkFiles(s, false);
      }

      if (shared) {
        const results = await Promise.all([once(a), once(b)]);
        const winner = results.findIndex((r) => r.status === "completed");
        assert.ok(
          winner >= 0,
          "Neither server completed the scheduled cleanup",
        );
        const done = results[winner];
        assert.equal(done.lastRun.purge, 3);
        assert.ok(["waiting", "busy"].includes(results[1 - winner].status));
        for (const [i, s] of [a, b].entries()) {
          const skipped = await once(s);
          assert.equal(skipped.status, "waiting");
          assert.deepEqual(skipped.lastRun, done.lastRun);
          assert.ok(!skipped.cleanup);
          await checkFiles(s, i === winner);
        }
      } else {
        assert.equal((await once(a)).status, "completed");
        assert.equal((await status(b)).status, "due");
        await checkFiles(b, false);
        assert.equal((await once(b)).status, "completed");
        for (const s of [a, b]) {
          const skipped = await once(s);
          assert.equal(skipped.status, "waiting");
          assert.equal(skipped.lastRun.purge, 3);
          await checkFiles(s, true);
        }
      }

      // Restart on the same persistent history. A shared history can switch
      // servers, while a per-server checkpoint keeps the original server ID.
      console.log("Interrupted cleanup · " + backend + " · " + scope);
      const crashed = await server(
        { ...a.env, STELE_SCHEDULER_SERVER_ID: "crash-a" },
        { ...coordination, namespace: namespace + "-crash-" + scope },
      );
      const planned = await cli(crashed, schedule + "--dry-run");
      assert.equal(planned.cleanup.summary.purge, 3);
      const initialHistory = await inventory(crashed.cwd);
      await interruptPurge(
        crashed,
        purgeFiles.map((path) => join(crashed.cwd, relative(source, path))),
      );
      const restart = shared
        ? {
            ...crashed,
            env: { ...crashed.env, STELE_SCHEDULER_SERVER_ID: "crash-b" },
          }
        : crashed;
      const partial = await inventory(restart.cwd);
      assert.ok(
        Object.keys(partial).some((file) => file.includes("/.cleanup/")),
      );
      if (backend === "mongodb") await expireMongoLease(restart, url);
      for (const flag of ["--status", "--dry-run"]) {
        const pending = await cli(restart, schedule + flag);
        assert.equal(pending.recovery, "pending");
        assert.deepEqual(await inventory(restart.cwd), partial);
      }
      const resumed = await once(restart);
      assert.equal(resumed.status, "completed");
      assert.equal(resumed.recovery, "resumed");
      assert.equal(resumed.lastRun.purge, 3);
      assert.deepEqual(resumed.cleanup.summary, planned.cleanup.summary);
      await checkFiles(restart, true);
      const complete = await inventory(restart.cwd);
      const journals = Object.keys(complete).filter(
        (name) =>
          !(name in initialHistory) &&
          /\/(pruning|restoration-pruning|audit-maintenance)\//.test(name),
      );
      assert.equal(journals.length, 3);
      const skipped = await once(restart);
      assert.equal(skipped.status, "waiting");
      assert.deepEqual(skipped.lastRun, resumed.lastRun);
      assert.deepEqual(await inventory(restart.cwd), complete);
    }
  }
}
