import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

type Job = {
  needs: string[] | string;
  if: string;
  permissions: Record<string, string>;
  environment?: string;
  strategy?: { matrix: { target: string } };
  steps: {
    id?: string;
    run?: string;
    uses?: string;
    env?: Record<string, string>;
  }[];
};

class Workflow {
  readonly jobs: Record<string, Job>;

  constructor(name: string) {
    const file = new URL(
      "../../../.github/workflows/" + name + ".yml",
      import.meta.url,
    );
    this.jobs = (
      Bun.YAML.parse(readFileSync(file, "utf8")) as {
        jobs: Record<string, Job>;
      }
    ).jobs;
  }

  run(
    job: "dispatch" | "stage",
    pkg: string,
    key: string,
    options: { corrupt?: boolean; oidc?: boolean; reject?: boolean } = {},
  ) {
    const dir = mkdtempSync(join(tmpdir(), "stele-dispatch-"));
    try {
      const archive = pkg + "-1.2.3.tgz";
      const digest = createHash("sha256").update(pkg).digest("hex");
      writeFileSync(join(dir, archive), options.corrupt ? "changed" : pkg);
      writeFileSync(join(dir, "SHA256SUMS"), digest + "  " + archive + "\n");
      const step = this.jobs[job].steps.find((s) => s.id === "submit")!;
      const mocks = [
        'gh() { printf "%s\\n" "$@"; }',
        'npm() { echo "npm $*"; [[ "$1" == install || "$REJECT" == no ]]; }',
        'command -v sha256sum >/dev/null || sha256sum() { shasum -a 256 "$@"; }',
      ];
      const result = spawnSync(
        "bash",
        ["-c", [...mocks, step.run].join("\n")],
        {
          cwd: dir,
          encoding: "utf8",
          env: {
            PATH: process.env.PATH,
            GH_REPO: "progchris2/stele",
            GITHUB_REPOSITORY: "progchris2/stele",
            GITHUB_STEP_SUMMARY: join(dir, "summary"),
            ACTIONS_ID_TOKEN_REQUEST_URL: options.oidc ? "mock" : "",
            ACTIONS_ID_TOKEN_REQUEST_TOKEN: options.oidc ? "mock" : "",
            REJECT: options.reject ? "yes" : "no",
            DIGEST: digest,
            ENVIRONMENT: "npm-" + key,
            PACKAGE: pkg,
            TAG: key + "-v1.2.3",
            ARCHIVE: archive,
          },
        },
      );
      return { result, digest };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

const release = new Workflow("release");
const publish = new Workflow("publish");

describe("npm approval workflows", () => {
  it("only dispatches after the selected releases succeed", () => {
    const { dispatch, release: delivery } = release.jobs;
    expect(dispatch.needs).toContain("release");
    expect(dispatch.if).toContain("github.ref == 'refs/heads/main'");
    expect(dispatch.if).toContain(
      "github.event.pull_request.merged_by.id == 27453440",
    );
    expect(dispatch.strategy?.matrix).toEqual(delivery.strategy?.matrix);
    expect(dispatch.permissions).toEqual({ actions: "write" });
    expect(dispatch.steps.some((step) => step.uses?.includes("checkout"))).toBe(
      false,
    );
  });

  it.each([
    ["stele-core", "core"],
    ["stele-view", "stele-view"],
    ["create-stele", "create-stele"],
  ])("passes only the qualified %s archive to publish.yml", (pkg, key) => {
    const { result, digest } = release.run("dispatch", pkg, key);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim().split("\n")).toEqual([
      "workflow",
      "run",
      "publish.yml",
      "--repo",
      "progchris2/stele",
      "--ref",
      "main",
      "-f",
      "package=" + pkg,
      "-f",
      "tag=" + key + "-v1.2.3",
      "-f",
      "sha256=" + digest,
    ]);
  });

  it("stops before dispatch if the artifact changed", () => {
    const { result } = release.run("dispatch", "stele-view", "stele-view", {
      corrupt: true,
    });
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain("publish.yml");
  });

  it("fails closed when the GitHub identity is unavailable", () => {
    const { result } = publish.run("stage", "stele-core", "core");
    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain("GitHub OIDC is unavailable");
    expect(result.stdout).not.toContain("npm stage publish");
  });

  it("names the trusted publisher on failure without retrying a direct publish", () => {
    const { result } = publish.run("stage", "stele-core", "core", {
      oidc: true,
      reject: true,
    });
    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain("progchris2/stele, publish.yml, npm-core");
    expect(result.stdout).not.toContain("npm publish");
  });

  it("submits a single verified archive without executing package scripts", () => {
    const { result } = publish.run("stage", "stele-view", "stele-view", {
      oidc: true,
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(
      "npm stage publish ./stele-view-1.2.3.tgz --registry=https://registry.npmjs.org/ --access public --ignore-scripts --provenance=false",
    );
  });

  it("isolates OIDC in the main-only staging job and leaves approval to npm", () => {
    const { verify, stage } = publish.jobs;
    expect(verify.permissions["id-token"]).toBeUndefined();
    expect(stage.needs).toBe("verify");
    expect(stage.if).toContain("github.ref == 'refs/heads/main'");
    expect(stage.environment).toBe("npm-${{ needs.verify.outputs.key }}");
    expect(stage.permissions).toEqual({ "id-token": "write" });
    expect(stage.steps.some((step) => step.uses?.includes("checkout"))).toBe(
      false,
    );
    const script = stage.steps.map((step) => step.run).join("\n");
    expect(script).toContain('npm stage publish "./$ARCHIVE"');
    expect(script).toContain("--ignore-scripts");
    expect(script).not.toMatch(
      /npm (?:publish|stage approve|dist-tag)|NPM_TOKEN|NODE_AUTH_TOKEN/,
    );
  });
});
