import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import manifest from "../package.json";

// Twing 7.3.1 still requests Locutus 2. Adapt its CJS imports at build
// time. A workspace override alone would leave downstream apps on Locutus 2.
export class TwigRuntime {
  static async prepare() {
    const input = await readFile(require.resolve("twing"), "utf8");
    const names = new Set<string>();
    // Twing only wraps template.body. Overridden blocks and macros are
    // stored separately in the AST and must enter the escaper as well.
    const wrap =
      'if (node.type === "template") {\n                                node.children.body = createAutoEscapeNode';
    if (input.split(wrap).length !== 3)
      throw new Error("Review Twing escaper before upgrading");
    const safe = input.replaceAll(
      wrap,
      wrap.replace(
        'node.type === "template"',
        '["template", "block", "macro"].includes(node.type)',
      ),
    );
    const output = safe.replace(
      /require\('locutus\/php\/(\w+)(?:\/(\w+))?'\)/g,
      (_, group: string, name?: string) => {
        const members = name
          ? [name]
          : group === "math"
            ? ["min", "max"]
            : ["htmlspecialchars"];
        const imports = members.map((key) => {
          const path = "locutus/php/" + group + "/" + key;
          if (typeof require(path)[key] !== "function")
            throw new Error("Missing " + path);
          names.add(path);
          return "require('" + path + "')." + key;
        });
        return name
          ? imports[0]!
          : "({" +
              members.map((key, i) => key + ":" + imports[i]).join(",") +
              "})";
      },
    );
    if (names.size !== 24)
      throw new Error("Unexpected Twing imports: " + names.size);
    for (const [, id] of output.matchAll(/require\('([^']+)'\)/g)) {
      if (
        id !== "path" &&
        !Object.hasOwn(manifest.dependencies, id!.split("/")[0]!)
      )
        throw new Error("Undeclared runtime dependency " + id);
    }
    const header =
      "// Twing " +
      manifest.devDependencies.twing +
      " (BSD-2-Clause, see LICENSE-TWING). Adapted for named Locutus 3 exports and block/macro escaping.\n";
    await writeFile(
      resolve(import.meta.dir, "../runtime/twing.cjs"),
      header + output,
    );
  }
}
if (import.meta.main) await TwigRuntime.prepare();
