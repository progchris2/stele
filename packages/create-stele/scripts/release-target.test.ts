import { describe, expect, it } from "vitest";
import { ReleaseTarget, localManifests } from "./release-target";

const core = { name: "stele-core", version: "1.0.1" };
const cli = { name: "create-stele", version: "1.0.0" };
const renderer = { name: "stele-view", version: "1.0.0" };
const digest = "a".repeat(64);
const manifests = {
  ...localManifests,
  core,
  "create-stele": cli,
  "stele-view": renderer,
};

describe("independent releases", () => {
  it("keeps the CLI tag while rejecting the unrelated unscoped package", () => {
    const target = ReleaseTarget.select("stele-cli-v0.2.0", manifests);
    expect(target.name).toBe("@progchris/stele-cli");
    expect(target.archive).toBe("progchris-stele-cli-0.2.0.tgz");
    expect(() => new ReleaseTarget("stele-cli", {name: "stele-cli", version: "0.1.0"})).toThrow();
  });
  it.each([
    "stele-database",
    "stele-orm",
    "stele-mongodb",
    "stele-scheduler",
    "stele-migrations",
    "stele-auth",
    "stele-upload",
    "stele-redis",
  ] as const)(
    "validates the %s tag and selected archive against the candidate commit",
    (key) => {
      const changed = { ...manifests, [key]: { name: key, version: "2.3.4" } };
      const tag = key + "-v2.3.4";
      expect(ReleaseTarget.select(tag, changed, key).archive).toEqual(
        key + "-2.3.4.tgz",
      );
      expect(() => ReleaseTarget.select(tag, changed, "core")).toThrow();
      expect(() => ReleaseTarget.select(tag + "-rc1", changed, key)).toThrow();
    },
  );
  it.each([
    ["core", core, "stele-core-1.0.1.tgz"],
    ["stele-view", renderer, "stele-view-1.0.0.tgz"],
    ["create-stele", cli, "create-stele-1.0.0.tgz"],
  ] as const)("selects only %s", (key, manifest, archive) => {
    const tag = key + "-v" + manifest.version;
    const target = ReleaseTarget.select(tag, manifests, key);
    expect(target.archive).toBe(archive);
    expect(target.name).toBe(manifest.name);
    expect(target.checksum(digest)).toBe(digest + "  " + archive + "\n");
  });

  it.each([
    "v1.0.0",
    "stele-view-v1.0.1",
    "stele-view-v1.0.0-beta",
    "core-v1.0.0",
    "core-v01.0.1",
    "core-v1.0.1\n",
    "core-v1.0.1-beta.0",
    "create-stele-v1.0.1",
    "../core-v1.0.1",
    "core-v1.0.1;exit",
    "other-v1.0.0",
  ])("rejects %j", (tag) => {
    expect(() => ReleaseTarget.select(tag, manifests)).toThrow();
  });

  it("rejects a mismatched selection, package or checksum", () => {
    const tag = "core-v1.0.1";
    expect(() =>
      ReleaseTarget.select(tag, manifests, "create-stele"),
    ).toThrow();
    expect(() =>
      ReleaseTarget.select(tag, {
        ...manifests,
        core: { ...core, name: cli.name },
      }),
    ).toThrow();
    const target = ReleaseTarget.select(tag, manifests);
    expect(() => target.checksum(digest + "  other.tgz")).toThrow();
    expect(() =>
      target.verify(digest, target.checksum(digest), "b".repeat(64)),
    ).toThrow();
    expect(() =>
      target.verify(digest, target.checksum(digest) + "other", digest),
    ).toThrow();
    expect(() =>
      target.verify(digest, target.checksum(digest), digest),
    ).not.toThrow();
  });
});
