import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import core from "../../../packages/core/package.json";
import generator from "../../../packages/create-stele/package.json";
import site from "../../website/package.json";
import manifest from "../package.json";

export class Guides {
  private static readonly root = resolve(import.meta.dir, "../../..");
  private static readonly docs = "apps/website/src/content/docs/";

  // The two packaged guides target the candidates. The site and playground
  // keep their published versions until the release is available on npm.
  private static versions(path: string) {
    const candidate =
      path === "packages/core/README.md" || path === "packages/create-stele/README.md";
    return {
      "stele-core": candidate ? core.version : manifest.dependencies["stele-core"],
      "stele-view": manifest.devDependencies["stele-view"],
      "create-stele": candidate ? generator.version : site.devDependencies["create-stele"],
    };
  }

  private static quickstart(path: string, name: string, template: string) {
    const cli = this.versions(path)["create-stele"];
    return [
      `bunx create-stele@${cli} ${name} --template ${template} --package-manager bun --install`,
      `cd ${name}`,
      "bun run dev",
      "",
    ].join("\n");
  }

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
    for (const path of [
      ...paths,
      "packages/stele-view/README.md",
      this.docs + "limits.md",
      this.docs + "fr/limits.md",
      this.docs + "changelog.md",
      this.docs + "fr/changelog.md",
    ]) {
      const text = this.read(path);
      for (const [name, version] of Object.entries(this.versions(path))) {
        const link = "https://www.npmjs.com/package/" + name + "/v/" + version;
        assert.ok(text.includes(link), path + " needs " + link);
      }
    }

    const versions = this.versions("README.md");
    for (const locale of ["", "fr/"]) {
      const prefix = this.docs + locale;
      const hexagonal = `bunx create-stele@${versions["create-stele"]} people --template hexagonal --package-manager bun --install`;
      assert.ok(this.read(prefix + "cli.md").includes(hexagonal), prefix + "cli.md");
      const upgrade = "bun add --exact stele-core@" + versions["stele-core"];
      assert.ok(this.read(prefix + "migration.md").includes(upgrade), prefix + "migration.md");
      const command = `bunx create-stele@${versions["create-stele"]} inventory --template module --with orm,mongodb,view --package-manager bun --install`;
      for (const page of ["cli.md", "persistence.md"]) {
        assert.ok(this.read(prefix + page).includes(command), prefix + page);
      }
      for (const page of ["persistence.md", "limits.md", "changelog.md"]) {
        const text = this.read(prefix + page);
        for (const name of [
          "stele-database",
          "stele-orm",
          "stele-mongodb",
          ...(page === "persistence.md"
            ? []
            : ["@progchris/stele-cli", "stele-migrations", "stele-scheduler"]),
        ]) {
          const link = `https://www.npmjs.com/package/${name}/v/0.1.0`;
          assert.ok(text.includes(link), prefix + page + " needs " + link);
        }
      }
    }

    for (const path of paths) {
      const text = this.read(path);
      const shell = text.match(/^```(?:bash|sh)\n([\s\S]*?)^```/m)?.[1];
      assert.equal(shell, this.quickstart(path, "demo", "module"), path);
      assert.ok(text.includes("curl http://127.0.0.1:4444/hello/Stele"), path);
      assert.ok(text.includes('{"message":"Hello, Stele!"}'), path);
      assert.ok(text.includes("1.4.2"), path);
      assert.ok(!text.includes("file:../packages/core"), path);
    }
    for (const path of [
      "README.md",
      "packages/create-stele/README.md",
      "packages/stele-view/README.md",
      this.docs + "view.mdx",
      this.docs + "fr/view.mdx",
    ]) {
      assert.ok(this.read(path).includes(this.quickstart(path, "notes", "twig")), path);
    }
    const readme = this.read("packages/create-stele/README.md");
    assert.ok(readme.includes(
      `bunx create-stele@${generator.version} people --template hexagonal --package-manager bun --install`,
    ));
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
