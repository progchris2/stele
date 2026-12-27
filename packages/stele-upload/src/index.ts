import manifest from "../package.json";
import { assertCoreCompatibility } from "stele-core";

assertCoreCompatibility({
  name: manifest.name,
  version: manifest.version,
  coreRange: manifest.peerDependencies["stele-core"],
  apiVersion: 1,
});

export { UploadMiddleware, sanitizeFilename } from "./upload.middleware";
export type { UploadedFile, UploadOptions, UploadResult } from "./upload.middleware";
