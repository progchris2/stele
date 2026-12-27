import manifest from "../package.json";
import { assertCoreCompatibility } from "stele-core";

assertCoreCompatibility({
  name: manifest.name,
  version: manifest.version,
  coreRange: manifest.peerDependencies["stele-core"],
  apiVersion: 1,
});

export { RedisQuotaStore } from "./redis-quota-store";
