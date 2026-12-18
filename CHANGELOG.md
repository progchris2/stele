# Stele changelog

## 1.0.0

Stele 1.0.0 pairs a class-based HTTP framework for Bun with a CLI that generates strict TypeScript applications. The local candidate was qualified on 17 December 2026.

| Package | Git tag | Release archive |
| --- | --- | --- |
| `@stele/core` | `core-v1.0.0` | `stele-core-1.0.0.tgz` |
| `create-stele` | `create-stele-v1.0.0` | `create-stele-1.0.0.tgz` |

The workflow creates a separate GitHub release for each package. Each npm publication requires manual approval. Publish `@stele/core` first so newly generated applications can install their framework dependency.

### @stele/core

- Added cooperative shutdown via `HttpContext.draining`, opt-in `rateLimit.excludeHealth`, explicit `Validator.bodyRequired` in HTTP and OpenAPI, and assignable contexts for partial input schemas.
- Added `Application.inspect()` and OpenAPI 3.1.1 export from registered controller actions. Added support for input conversion through Standard JSON Schema.
- Added constructor injection for `ConfigService` and class-based `ServiceOverride` for isolated tests.
- Added a startup deadline and bounded waits for pending in-memory work and probes. A service stays alive until pending work settles and cleanup can complete.
- Reduced repeated work in optional route matching. Invalid validators and malformed security header configuration now fail during startup.
- Restricted the distribution to application runtime files. The YAML loader and legacy kernel remain in the repository for regression testing.

**Migration required.** The default listener now binds to loopback. Paths and method declarations undergo stricter validation. Consult the [migration guide](docs/migration-1.0.md) before upgrading.

### create-stele

- Generated applications use `@stele/core ^1.0.0`, strict TypeScript and loopback by default.
- Added `--help`, `--version`, `bun run routes` and `bun run openapi`.
- Verified scaffolds by installing the actual CLI and core archives in temporary external projects.

### Pilots and qualification

- Group concurrent Atelier reservations in bounded SQLite transactions. Preserve durability, idempotency and individual conflict responses.
- Keep the 400 requests/s per pilot check on release pull requests. Add local Docker stress, endurance and comparison commands for OrbStack.

### Release process

- Require pull requests into `develop` and owner-only promotions from `develop` to `main`. Release only the selected packages after qualification.
- Split CI, performance, GitHub releases and manual npm staging into separate [workflows](docs/publication.md).
- Read package versions from their manifests and identify each pilot’s local core archive by its SHA-256 to prevent stale installs.

## 0.2.0

Introduced the class-based application API, constructor injection, controller actions, typed route groups, middleware, guards, validators and in-memory testing. Removed the public YAML, function-based and container entry points. See the [0.1 migration guide](docs/migration-0.2.0.md).
