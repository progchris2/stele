import manifest from "../package.json";
import { assertCoreCompatibility } from "stele-core";

assertCoreCompatibility({
  name: manifest.name,
  version: manifest.version,
  coreRange: manifest.peerDependencies["stele-core"],
  apiVersion: 1,
});

export { AuthGuard } from "./auth.guard";
export type { JWTPayload } from "./auth.guard";
