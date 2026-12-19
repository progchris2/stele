import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFile, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import core from "../../core/package.json";
import cli from "../package.json";
import view from "../../stele-view/package.json";
import database from "../../stele-database/package.json";
import orm from "../../stele-orm/package.json";
import mongodb from "../../stele-mongodb/package.json";

type Manifest = { name: string; version: string };
export const localManifests = {
  core,
  "create-stele": cli,
  "stele-view": view,
  "stele-database": database,
  "stele-orm": orm,
  "stele-mongodb": mongodb,
};
type Key = keyof typeof localManifests;
export type ReleaseManifests = Record<Key, Manifest>;
export const releaseKeys = Object.keys(localManifests) as Key[];

export class ReleaseTarget {
  readonly tag: string;
  readonly archive: string;
  readonly name: string;

  constructor(
    readonly key: Key,
    manifest: Manifest,
  ) {
    this.name = key === "core" ? "stele-core" : key;
    assert.equal(manifest.name, this.name);
    assert.match(
      manifest.version,
      /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/,
    );
    this.tag = key + "-v" + manifest.version;
    this.archive = this.name + "-" + manifest.version + ".tgz";
  }

  static select(tag: string, manifests: ReleaseManifests, selection?: string) {
    const key = releaseKeys.find((k) => tag.startsWith(k + "-v"));
    assert.ok(key, "Unknown release package");
    const manifest = manifests[key];
    assert.equal(
      tag,
      key + "-v" + manifest.version,
      "Tag does not match the package version",
    );
    if (selection !== undefined)
      assert.equal(selection, key, "Wrong package selected");
    return new ReleaseTarget(key, manifest);
  }

  checksum(digest: string) {
    assert.match(digest, /^[a-f0-9]{64}$/);
    return digest + "  " + this.archive + "\n";
  }

  verify(digest: string, checksums: string, approved: string) {
    assert.equal(
      checksums,
      this.checksum(digest),
      "Unexpected release checksums",
    );
    assert.equal(digest, approved, "Digest differs from manual input");
  }

  async verifyDownload(approved: string) {
    const root = resolve(import.meta.dir, "../../..");
    const directory = resolve(root, "dist/rebuilt");
    if (this.key === "stele-view") {
      const { TwigRuntime } = await import("../../stele-view/scripts/prepare");
      await TwigRuntime.prepare();
    }
    execFileSync(
      process.execPath,
      ["pm", "pack", "--ignore-scripts", "--destination", directory, "--quiet"],
      {
        cwd: resolve(root, "packages", this.key),
      },
    );
    const data = await readFile(resolve(root, "dist/release", this.archive));
    assert.ok(
      data.equals(await readFile(resolve(directory, this.archive))),
      "Release differs from tagged sources",
    );
    this.verify(
      createHash("sha256").update(data).digest("hex"),
      await readFile(resolve(root, "dist/release/SHA256SUMS"), "utf8"),
      approved,
    );
  }
}

if (import.meta.main) {
  const [tag, selection, approved] = Bun.argv.slice(2);
  const target = ReleaseTarget.select(tag, localManifests, selection);
  if (selection !== undefined) {
    assert.ok(approved, "Missing approved digest");
    await target.verifyDownload(approved);
  }
  await appendFile(
    process.env.GITHUB_OUTPUT!,
    "archive=" + target.archive + "\n",
  );
}
