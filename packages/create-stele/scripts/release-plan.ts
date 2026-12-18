import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFile, readFile } from "node:fs/promises";
import { ReleaseTarget } from "./release-target";
import view from "../../stele-view/package.json";

type Manifest = { name: string; version: string };
type PullRequest = {
  head: { ref: string; repo: { full_name: string } | null };
  base: { ref: string };
  body: string | null;
  merged?: boolean;
  merged_by?: { id: number } | null;
};

export class ReleasePlan {
  constructor(
    private readonly core: Manifest,
    private readonly cli: Manifest,
    private readonly existing: string[],
    private readonly renderer: Manifest = view,
  ) {}

  fromPullRequest(pr: PullRequest) {
    assert.equal(pr.base.ref, "main");
    assert.equal(
      pr.head.ref,
      "develop",
      "Only develop can be merged into main",
    );
    assert.equal(
      pr.head.repo?.full_name,
      "progchris2/stele",
      "Foreign develop branch",
    );
    if (pr.merged)
      assert.equal(pr.merged_by?.id, 27453440, "Only progchris2 can release");

    const names = (pr.body ?? "").split(/\r?\n/).flatMap((line) => {
      const match = /^- \[[xX]\] Release (.+)$/.exec(line.trimEnd());
      return match ? [match[1]] : [];
    });
    assert.ok(
      names.length,
      "Check at least one Release box in the pull request description",
    );
    assert.equal(
      new Set(names).size,
      names.length,
      "Duplicate release selection",
    );
    return names.map((name) => {
      assert.ok(
        name === "stele-core" ||
          name === "create-stele" ||
          name === "stele-view",
        "Unknown release package",
      );
      const target =
        name === "stele-core"
          ? new ReleaseTarget("core", this.core)
          : name === "stele-view"
            ? new ReleaseTarget("stele-view", this.renderer)
            : new ReleaseTarget("create-stele", this.cli);
      assert.ok(
        !this.existing.includes(target.tag),
        "Tag already exists: " + target.tag,
      );
      return target;
    });
  }

  static async run() {
    const env = process.env;
    const event = JSON.parse(await readFile(env.GITHUB_EVENT_PATH!, "utf8"));
    const rehearsal = env.GITHUB_EVENT_NAME === "workflow_dispatch";
    const pr = event.pull_request;
    const git = (...args: string[]) =>
      execFileSync("git", args, { encoding: "utf8" }).trim();
    const commit = rehearsal || pr.merged ? env.GITHUB_SHA! : pr.head.sha;
    assert.match(commit, /^[a-f0-9]{40}$/);
    if (!rehearsal && pr.merged) {
      assert.equal(commit, pr.merge_commit_sha);
      assert.equal(git("rev-parse", commit + "^2"), pr.head.sha);
      git("merge-base", "--is-ancestor", commit, "origin/main");
    }
    const manifest = (key: string) =>
      JSON.parse(git("show", commit + ":packages/" + key + "/package.json"));
    const core = manifest("core");
    const cli = manifest("create-stele");
    const renderer = manifest("stele-view");
    const tags = git("tag", "--list").split("\n").filter(Boolean);
    // A rerun may finish a partially uploaded release, never move an existing tag.
    const retry = !rehearsal && pr.merged && Number(env.GITHUB_RUN_ATTEMPT) > 1;
    const plan = new ReleasePlan(
      core,
      cli,
      retry
        ? tags.filter(
            (tag) => git("rev-parse", "refs/tags/" + tag + "^{}") !== commit,
          )
        : tags,
      renderer,
    );
    const targets = rehearsal
      ? [
          ReleaseTarget.select(
            event.inputs.candidate,
            core,
            cli,
            undefined,
            renderer,
          ),
        ]
      : plan.fromPullRequest(pr);

    await appendFile(
      env.GITHUB_OUTPUT!,
      "targets=" + JSON.stringify(targets) + "\n",
    );
    await appendFile(
      env.GITHUB_STEP_SUMMARY!,
      targets.map((t) => "- " + t.tag + " → " + t.archive).join("\n") + "\n",
    );
  }
}

if (import.meta.main) await ReleasePlan.run();
