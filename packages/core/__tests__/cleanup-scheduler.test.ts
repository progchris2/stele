import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, {recursive:true,force:true});
});

it("uses the application's injected persistence without reloading conflicting shell or .env values", () => {
  const cwd = mkdtempSync(join(tmpdir(), "stele-schedule-app-"));
  roots.push(cwd);
  const core = resolve(import.meta.dirname, "..");
  mkdirSync(join(cwd, "node_modules"));
  symlinkSync(core, join(cwd, "node_modules/stele-core"), "dir");
  writeFileSync(
    join(cwd, "stele.config.ts"),
    'export default { drivers:["database","mongodb"], simulation:{comparison:{cleanupSchedule:{everyMinutes:60}}} };',
  );
  writeFileSync(
    join(cwd, ".env"),
    "DATABASE_URL=postgres://localhost/project\nPERSISTENCE_DRIVER=mongodb\n",
  );
  const result = spawnSync(
    process.execPath,
    [
      "-e",
      `
    import { Application, ConfigService } from "stele-core";
    import { CleanupScheduler } from "stele-core/scheduler";
    class Api extends Application { services = [CleanupScheduler] }
    const app = new Api({config:new ConfigService({})});
    await app.start();
    try {
      for (let i=0;i<100 && !await Bun.file(".stele/scheduler/cleanup.sqlite").exists();i++)
        await Bun.sleep(25);
    } finally { await app.stop() }
  `,
    ],
    {
      cwd,
      env: {
        ...process.env,
        PERSISTENCE_DRIVER: "database",
        DATABASE_URL: "postgres://localhost/shell",
      },
      encoding: "utf8",
      timeout: 8000,
    },
  );
  expect(result.status, result.stderr).toBe(0);
  function status(driver: string, url: string) {
    const child = spawnSync(
      process.execPath,
      [join(core, "bin/stele.ts"), "migration:schedule", "--status", "--json"],
      {
        cwd,
        encoding: "utf8",
        env: { ...process.env, PERSISTENCE_DRIVER: driver, DATABASE_URL: url },
        timeout: 5000,
      },
    );
    expect(child.status, child.stderr).toBe(0);
    return JSON.parse(child.stdout).status;
  }
  expect(status("database", "sqlite://./app.sqlite")).toBe("waiting");
  expect(status("database", "postgres://localhost/shell")).toBe("due");
  expect(status("mongodb", "sqlite://./app.sqlite")).toBe("due");
}, 15000);
