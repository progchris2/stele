import { describe, expect, it } from "vitest";
import { ReleasePlan } from "./release-plan";

const repository = "progchris2/stele";
const source = { ref: "develop", repo: { full_name: repository } };
const core = { name: "stele-core", version: "1.0.1" };
const cli = { name: "create-stele", version: "1.0.0" };
const both = "- [x] Release stele-core\r\n- [X] Release create-stele";
const pr = { head: source, base: { ref: "main" }, body: both };
const plan = new ReleasePlan(core, cli, []);

describe("release pull requests", () => {
  it("keeps the original tags while preparing both replacement packages", () => {
    const next = new ReleasePlan(core, { ...cli, version: "1.0.1" }, [
      "core-v1.0.0",
      "create-stele-v1.0.0",
    ]);
    expect(next.fromPullRequest(pr)).toEqual([
      {
        key: "core",
        name: "stele-core",
        tag: "core-v1.0.1",
        archive: "stele-core-1.0.1.tgz",
      },
      {
        key: "create-stele",
        name: "create-stele",
        tag: "create-stele-v1.0.1",
        archive: "create-stele-1.0.1.tgz",
      },
    ]);
  });

  it("selects only the checked package, even for an initial release", () => {
    const body = "- [ ] Release stele-core\n- [x] Release create-stele";
    expect(plan.fromPullRequest({ ...pr, body }).map((t) => t.tag)).toEqual([
      "create-stele-v1.0.0",
    ]);
    expect(
      plan
        .fromPullRequest({ ...pr, body: "- [x] Release stele-core" })
        .map((t) => t.tag),
    ).toEqual(["core-v1.0.1"]);
  });
  it("selects both independent versions", () => {
    expect(plan.fromPullRequest(pr).map((t) => t.tag)).toEqual([
      "core-v1.0.1",
      "create-stele-v1.0.0",
    ]);
  });
  it.each([
    null,
    "",
    "- [ ] Release stele-core",
    "- [x] Release other",
    both + "\n- [x] Release stele-core",
    "> - [x] Release stele-core",
  ])("rejects empty or ambiguous selection %j", (body) => {
    expect(() => plan.fromPullRequest({ ...pr, body })).toThrow();
  });
  it.each([
    { head: { ...source, ref: "feature" } },
    { head: { ...source, repo: { full_name: "fork/stele" } } },
    { head: { ...source, repo: null } },
    { base: { ref: "develop" } },
    { merged: true, merged_by: { id: 1 } },
  ])("rejects an unauthorized route %j", (overrides) => {
    expect(() => plan.fromPullRequest({ ...pr, ...overrides })).toThrow();
  });
  it("checks the owner again on merge", () => {
    expect(
      plan.fromPullRequest({
        ...pr,
        merged: true,
        merged_by: { id: 27453440 },
      }),
    ).toHaveLength(2);
  });
  it("blocks the whole request if a selected tag already exists", () => {
    const next = new ReleasePlan(core, cli, ["core-v1.0.1"]);
    expect(() => next.fromPullRequest(pr)).toThrow("core-v1.0.1");
    expect(
      next.fromPullRequest({ ...pr, body: "- [x] Release create-stele" }),
    ).toHaveLength(1);
  });
  it("rejects invalid manifest versions", () => {
    const next = new ReleasePlan({ ...core, version: "1.0.1-rc.0" }, cli, []);
    expect(() => next.fromPullRequest(pr)).toThrow();
  });
});
