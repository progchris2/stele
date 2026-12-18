import { Guides } from "./guides";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const docs = join(import.meta.dir, "../../website/src/content/docs");
const root = join(import.meta.dir, "..");
const dir = await mkdtemp(join(root, ".examples-"));
const examples: string[] = [];
try {
  for (const file of await readdir(docs)) {
    if (!/\.mdx?$/.test(file)) continue;
    const blocks: string[][] = [];
    for (const locale of ["", "fr"]) {
      const text = await readFile(join(docs, locale, file), "utf8");
      blocks.push(
        Array.from(
          text.matchAll(/^```ts\n([\s\S]*?)^```/gm),
          (match) => match[1]!,
        ),
      );
    }
    const [en, fr] = blocks;
    assert.deepEqual(fr, en, "Keep runnable snippets identical in " + file);
    for (const code of en!) {
      const example = join(
        dir,
        file +
          "-" +
          examples.length +
          (file === "testing.md" ? ".test.ts" : ".ts"),
      );
      const exercise =
        file === "first-api.md"
          ? `
try {
  for (const [id, status] of [["7", 200], ["99", 404]] as const) {
    const result = await fetch("http://127.0.0.1:" + app.port + "/books/" + id);
    if (result.status !== status) throw new Error("Unexpected status for book " + id);
  }
} finally { await app.stop(); }`
          : "";
      await writeFile(example, code + exercise);
      examples.push(example);
    }
  }
  const guides = Guides.verify();
  const bilingual = examples.length;
  for (const [index, source] of guides.entries()) {
    const file = join(dir, "readme-" + index + ".ts");
    await writeFile(
      file,
      source +
        `
try {
  const response = await fetch("http://127.0.0.1:" + app.port + "/users/42");
  if (response.status !== 200 || JSON.stringify(await response.json()) !== '{"id":"42"}')
    throw new Error("Unexpected README response");
} finally { await app.stop(); }`,
    );
    examples.push(file);
  }
  assert.ok(bilingual >= 13);
  await writeFile(
    join(dir, "tsconfig.json"),
    JSON.stringify({ extends: "../tsconfig.json", include: ["*.ts"] }),
  );
  execFileSync(join(root, "node_modules/.bin/tsc"), ["-p", dir], {
    stdio: "inherit",
  });
  for (const file of examples) {
    execFileSync(
      process.execPath,
      file.endsWith(".test.ts") ? ["test", file] : [file],
      {
        cwd: root,
        env: { ...process.env, HOST: "127.0.0.1", PORT: "0" },
        timeout: 15_000,
        stdio: ["ignore", "ignore", "inherit"],
      },
    );
  }
  console.log(
    `${bilingual} bilingual TypeScript examples and ${guides.length} README examples verified`,
  );
} finally {
  await rm(dir, { recursive: true, force: true });
}
