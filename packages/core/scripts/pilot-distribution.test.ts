import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { Distribution, names } from "./pilot-runtime";
import { tooling } from "./tooling-archives";

async function lock(path: string) {
  return Bun.JSONC.parse(await readFile(join(path, "bun.lock"), "utf8")) as {
    overrides: Record<string, string>;
    packages: Record<string, [string, unknown, string]>;
  };
}

it("pins the four local archives in each pilot and preserves the registry lock", async () => {
  const stage = await mkdtemp(join(tmpdir(), "stele-pilot-pack-"));
  try {
    const distribution = new Distribution(stage);
    await distribution.build(names);
    for (const name of names) {
      const directory = join(stage, "sources", name);
      const original = await lock(
        join(import.meta.dirname, "../../../pilots", name),
      );
      const candidate = await lock(directory);
      const pkg = JSON.parse(
        await readFile(join(directory, "package.json"), "utf8"),
      );
      expect(candidate.overrides).toEqual(pkg.overrides);
      for (const key of ["stele-core", ...tooling.map((p) => p.name)]) {
        const path = (key === "stele-core" ? pkg.dependencies : pkg.overrides)[
          key
        ].slice(5);
        const data = await readFile(join(directory, path));
        const sha = createHash("sha256").update(data).digest("hex");
        expect(path).toBe("vendor/" + key.replace("@progchris/", "progchris-") + "-" + sha + ".tgz");
        const entry = candidate.packages[key]!;
        expect(entry[0]).toBe(key + "@" + path);
        expect(entry[2]).toBe(
          "sha512-" + createHash("sha512").update(data).digest("base64"),
        );
        delete original.packages[key];
        delete candidate.packages[key];
      }
      expect(candidate.packages).toEqual(original.packages);
    }
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
});

it("keeps build time out of the three pilot archives", async () => {
  const stage = await mkdtemp(join(tmpdir(), "stele-pilot-pack-"));
  try {
    const distribution = new Distribution(stage);
    const first = await distribution.build(names);
    for (const name of names) {
      const directory = join(stage, "sources", name);
      for (const path of ["package.json", "bun.lock", "src/application.ts"]) {
        const file = join(directory, path);
        expect((await stat(file)).mtimeMs).toBe(0);
      }
    }
    const second = await distribution.build(names);
    expect(second.checksums).toEqual(first.checksums);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
});
