import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { Distribution, names } from "./pilot-runtime";

it("keeps build time out of the three pilot archives", async () => {
  const stage = await mkdtemp(join(tmpdir(), "stele-pilot-pack-"));
  try {
    const distribution = new Distribution(stage);
    const first = await distribution.build(names);
    for (const name of names) {
      for (const path of ["package.json", "bun.lock", "src/application.ts"]) {
        const file = join(stage, "sources", name, path);
        expect((await stat(file)).mtimeMs).toBe(0);
      }
    }
    const second = await distribution.build(names);
    expect(second.checksums).toEqual(first.checksums);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
});
