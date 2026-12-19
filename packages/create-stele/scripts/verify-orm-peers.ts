import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { localManifests, ReleaseTarget } from "./release-target";

const peers = localManifests["stele-orm"].peerDependencies;

// Rehearsals use the exact candidate archives. A real release must also
// resolve the ORM's declared peers from public npm before any tags are made.
export async function verifyOrmPeers(stage?: string) {
  const dir = await mkdtemp(join(tmpdir(), "stele-orm-peers-"));
  try {
    const source =
      stage ??
      resolve(import.meta.dir, "../../../dist", localManifests.core.version);
    const archive = (key: "core" | "stele-database" | "stele-orm") =>
      "file:" +
      join(source, new ReleaseTarget(key, localManifests[key]).archive);
    const dependencies = {
      "stele-orm": archive("stele-orm"),
      "stele-database": stage
        ? archive("stele-database")
        : peers["stele-database"],
      "stele-core": stage ? archive("core") : peers["stele-core"],
    };
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify({ name: "orm-peer-check", private: true, dependencies }),
    );
    execFileSync(
      "npm",
      [
        "install",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--strict-peer-deps",
        "--registry=https://registry.npmjs.org/",
      ],
      { cwd: dir, stdio: "inherit", timeout: 120_000 },
    );
    const manifest = (name: string) =>
      Bun.file(join(dir, "node_modules", name, "package.json")).json();
    const orm = await manifest("stele-orm");
    assert.equal(orm.version, localManifests["stele-orm"].version);
    assert.deepEqual(orm.peerDependencies, peers);
    for (const [name, range] of Object.entries(peers)) {
      const installed = await manifest(name);
      assert.equal(installed.name, name);
      assert.ok(
        Bun.semver.satisfies(installed.version, range),
        "Incompatible ORM peer " + name,
      );
      assert.equal(
        installed.repository?.url,
        localManifests.core.repository.url,
      );
      console.log(
        "Verified ORM peer",
        name,
        installed.version,
        stage ? "(local)" : "(npm)",
      );
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  try {
    await verifyOrmPeers();
  } catch (cause) {
    throw new Error(
      `Cannot qualify stele-orm. Check access to npm and the published peers stele-database@${peers["stele-database"]} and stele-core@${peers["stele-core"]} before creating tags.`,
      { cause },
    );
  }
}
