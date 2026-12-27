import { execFileSync } from "node:child_process";
import { join } from "node:path";
import scheduler from "../../stele-scheduler/package.json";
import migrations from "../../stele-migrations/package.json";
import cli from "../../stele-cli/package.json";

export const tooling = [scheduler, migrations, cli] as const;

// Only local qualification needs these overrides. The published manifests
// contain exact semver dependencies resolved by Bun at pack time.
export function toolingArchives(stage: string): Record<string, string> {
  const prefix = stage === "." ? "./" : stage + "/";
  return Object.fromEntries(
    tooling.map(({ name, version }) => [
      name,
      "file:" + prefix + name.replace("@progchris/", "progchris-") + "-" + version + ".tgz",
    ]),
  );
}

export function packTooling(stage: string): Record<string, string> {
  const archives = toolingArchives(stage);
  for (const { name } of tooling) {
    execFileSync(
      process.execPath,
      ["pm", "pack", "--destination", stage, "--ignore-scripts", "--quiet"],
      { cwd: join(import.meta.dirname, "../..", name.replace("@progchris/", "")) },
    );
  }
  return archives;
}
