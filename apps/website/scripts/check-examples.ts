import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export class ExampleChecks {
  static read(document: Document, id: string, type: string, attr = "data-example-id") {
    const blocks = document.querySelectorAll('[' + attr + '="' + id + '"] [data-' + type + ']');
    assert.equal(blocks.length, 1, id + " " + type);
    const block = blocks[0];
    const text = Array.from(block.querySelectorAll(".ec-line .code"), line =>
      line.textContent.replace(/^\n$/, ""),
    ).join("\n");
    // Expressive Code stores copied lines separated by U+007F.
    const copy = block.querySelector("button[data-code]")?.getAttribute("data-code")?.replaceAll("\x7f", "\n");
    assert.equal(copy, text, id + " copy button differs from visible " + type);
    return text;
  }

  static verify(en: Document, fr: Document) {
    const root = resolve("../playground");
    const dir = mkdtempSync(join(root, ".examples-"));
    try {
      const cases = ["hello", "users", "validation"].map(id => {
        const source = this.read(en, id, "source");
        const output = this.read(en, id, "expected");
        assert.equal(this.read(fr, id, "source"), source, id + " FR source");
        assert.equal(this.read(fr, id, "expected"), output, id + " FR output");
        const file = join(dir, id + ".ts");
        writeFileSync(file, source);
        return { file, output };
      });
      writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
        extends: "../tsconfig.json", include: ["*.ts"],
      }));
      execFileSync(join(root, "node_modules/.bin/tsc"), ["-p", dir], { stdio: "inherit" });
      for (const { file, output } of cases) {
        const result = execFileSync("bun", [file], { cwd: root, encoding: "utf8", timeout: 10_000 });
        assert.deepEqual(JSON.parse(result), JSON.parse(output), file);
      }
      console.log(cases.length + " bilingual examples copied, type-checked and executed.");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}
