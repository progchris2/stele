import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import manifest from "../package.json";

export class Guides {
  private static readonly root = resolve(import.meta.dir, "../../..");
  private static readonly docs = "apps/website/src/content/docs/";
  private static readonly command =
    "bunx create-stele@1.0.1 demo --template module --package-manager bun --install";

  private static read(path: string) {
    return readFileSync(resolve(this.root, path), "utf8");
  }

  static verify() {
    const paths = [
      "README.md",
      "packages/core/README.md",
      "packages/create-stele/README.md",
      "docs/getting-started.md",
      this.docs + "getting-started.md",
      this.docs + "fr/getting-started.md",
    ];
    const stable = manifest.dependencies["stele-core"];
    assert.ok(this.read("README.md").includes("stele-core/v/" + stable + ")"));
    assert.ok(
      this.read("apps/website/src/components/SiteHero.astro").includes(
        "'" + this.command + "'",
      ),
    );
    for (const path of paths) {
      const text = this.read(path);
      const shell = text.match(/^```(?:bash|sh)\n([\s\S]*?)^```/m)?.[1];
      assert.equal(shell, this.command + "\ncd demo\nbun run dev\n", path);
      assert.ok(text.includes("curl http://127.0.0.1:4444/hello/Stele"), path);
      assert.ok(text.includes('{"message":"Hello, Stele!"}'), path);
      assert.ok(text.includes("1.4.2"), path);
      assert.ok(!text.includes("file:../packages/core"), path);
    }
    const en = this.read(this.docs + "configuration.md");
    const fr = this.read(this.docs + "fr/configuration.md");
    const settings = (source: string) =>
      source
        .split("\n")
        .filter((line) => /^\| (`|—)/.test(line))
        .map((line) => line.split("|").slice(1, 4));
    assert.ok(settings(en).length >= 20);
    assert.deepEqual(settings(en), settings(fr), "Translated settings differ");
    assert.ok(
      this.read("packages/core/README.md").includes(
        en.slice(
          en.indexOf("| Option |"),
          en.indexOf("\n\n", en.indexOf("| Option |")),
        ),
      ),
      "Core configuration table differs from the site",
    );
    const problem = (locale: string) =>
      JSON.parse(
        this.read(this.docs + locale + "validation.md")
          .split("```json\n")[1]!
          .split("```")[0]!,
      );
    assert.deepEqual(problem(""), problem("fr/"));
    for (const [page, source] of [
      ["validation", "validation"],
      ["services", "users"],
    ] as const) {
      assert.equal(
        this.read(this.docs + page + ".md")
          .split("```ts\n")[1]!
          .split("```")[0]!
          .trim(),
        this.read("apps/playground/src/" + source + ".ts").trim(),
        page,
      );
    }
    return ["README.md", "packages/core/README.md"].map((file) => {
      const firstExample = this.read(file).match(
        /^```ts\n([\s\S]*?)^```/m,
      )?.[1];
      assert.ok(firstExample, file + " needs a runnable first application");
      return firstExample;
    });
  }
}
