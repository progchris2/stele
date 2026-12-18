import { describe, expect, it } from "vitest";
import { ReleaseTarget } from "./release-target";

const core = { name: "stele-core", version: "1.0.1" };
const cli = { name: "create-stele", version: "1.0.0" };
const renderer = { name: "stele-view", version: "1.0.0" };
const digest = "a".repeat(64);

describe("independent releases", () => {
  it.each([
    ["core", core, "stele-core-1.0.1.tgz"],
    ["stele-view", renderer, "stele-view-1.0.0.tgz"],
    ["create-stele", cli, "create-stele-1.0.0.tgz"],
  ] as const)("selects only %s", (key, manifest, archive) => {
    const tag = key + "-v" + manifest.version;
    const target = ReleaseTarget.select(tag, core, cli, key, renderer);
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
    expect(() =>
      ReleaseTarget.select(tag, core, cli, undefined, renderer),
    ).toThrow();
  });

  it("rejects a mismatched selection, package or checksum", () => {
    const tag = "core-v1.0.1";
    expect(() =>
      ReleaseTarget.select(tag, core, cli, "create-stele"),
    ).toThrow();
    expect(() =>
      ReleaseTarget.select(tag, { ...core, name: cli.name }, cli),
    ).toThrow();
    const target = ReleaseTarget.select(tag, core, cli);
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
