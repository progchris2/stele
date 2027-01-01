import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { SteleConfig } from "./config";

// stele-orm 0.1.0 expects a standalone default export and resolves directory
// relative to this module. The CLI runs in the project root with its target URL.
const file = pathToFileURL(resolve("stele.config.ts"));
const config: SteleConfig = (await import(file.href)).default;
if (!config.orm) throw new Error("Missing orm configuration in stele.config.ts");
export default { ...config.orm, directory: resolve(config.orm.directory) };
