import core from "../package.json";

/** Major version of the public Stele extension contract (Module, Service, RouteGroup, Middleware, Guard, Probe, Provider). */
export const STELE_EXTENSION_API_VERSION = 1;

export type ExtensionManifest = Readonly<{
  name: string;
  version: string;
  /** SemVer range of compatible stele-core versions (e.g. "^1.1.1"). */
  coreRange: string;
  /** Optional extension contract version declared by the package. */
  apiVersion?: number;
}>;

/** Check whether a stele-core version satisfies an extension's declared SemVer range. */
export function isCompatibleCoreVersion(
  coreVersion: string,
  requiredRange: string,
): boolean {
  if (!coreVersion.trim() || !requiredRange.trim()) return false;
  try {
    return Bun.semver.satisfies(coreVersion, requiredRange);
  } catch {
    return false;
  }
}

/** Assert that an external extension manifest is compatible with the active stele-core version. */
export function assertCoreCompatibility(
  manifest: ExtensionManifest,
  coreVersion: string = core.version,
): void {
  if (
    manifest.apiVersion !== undefined &&
    manifest.apiVersion !== STELE_EXTENSION_API_VERSION
  ) {
    throw new Error(
      `Extension "${manifest.name}@${manifest.version}" targets extension API v${manifest.apiVersion}, but stele-core provides v${STELE_EXTENSION_API_VERSION}`,
    );
  }
  if (!isCompatibleCoreVersion(coreVersion, manifest.coreRange)) {
    throw new Error(
      `Extension "${manifest.name}@${manifest.version}" requires stele-core ${manifest.coreRange}, but found ${coreVersion}`,
    );
  }
}
