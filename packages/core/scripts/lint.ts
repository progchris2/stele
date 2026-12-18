import { ESLint } from "eslint";
import config from "../eslint.config";

const eslint = new ESLint({ overrideConfigFile: true, overrideConfig: config });
const manifest = (await Bun.file("package.json").json()) as { files: string[] };
const results = await eslint.lintFiles(
  manifest.files.filter(
    (path) => path.endsWith(".ts") || path.endsWith(".cts"),
  ),
);
const format = await eslint.loadFormatter("stylish");
const report = await format.format(results);
if (report) console.log(report);
if (results.some((file) => file.errorCount)) process.exitCode = 1;
else console.log("Public API lint passed (" + results.length + " files)");
