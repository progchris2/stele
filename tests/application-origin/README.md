# Origin application tests

These tests were extracted with `@stele/core` but depend on private sources from the originating application: database and Redis adapters, OIDC signing, migrations, and controllers.

They are preserved here as migration evidence and are intentionally excluded from the core package's test and typecheck commands. They are not executable in this repository because their owning application and prerequisites are absent.

Before reactivating a scenario, move it to the owning application or rewrite it against public Stele contracts with explicit prerequisites and a dedicated command. Do not treat this directory as passing integration coverage for `@stele/core`.
