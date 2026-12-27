import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { localManifests, ReleaseTarget } from "./release-target";
import { verifyOrmPeers } from "./verify-orm-peers";
import { packTooling } from "../../core/scripts/tooling-archives";

it("rejects an installed ORM with matching metadata but no runtime exports", async () => {
  const stage = mkdtempSync(join(tmpdir(), "stele-orm-fixture-"));
  onTestFinished(() => rmSync(stage, { recursive: true, force: true }));
  vi.stubEnv("npm_config_cache", join(stage, "cache"));
  vi.stubEnv("npm_config_offline", "true");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const dir = join(stage, "package");
  mkdirSync(dir);

  // Keep the install offline. All archives satisfy the version checks.
  packTooling(stage);
  const entries = {
    core: "export class Application {} export class ConfigService {} export class Service {}",
    "stele-database": "export class DatabaseService {}",
    "stele-orm": "export {};",
  };
  for (const key of ["core", "stele-database", "stele-orm"] as const) {
    const manifest = localManifests[key];
    const { name, version, repository } = manifest;
    const archive = new ReleaseTarget(key, manifest).archive;
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        name,
        version,
        repository,
        exports: "./index.js",
        peerDependencies:
          key === "stele-orm" ? localManifests[key].peerDependencies : {},
      }),
    );
    writeFileSync(join(dir, "index.js"), entries[key]);
    execFileSync("tar", ["-czf", archive, "package"], { cwd: stage });
  }
  await expect(verifyOrmPeers(stage)).rejects.toThrow(
    /node_modules\/stele-orm\/index\.js/,
  );
}, 30_000);
