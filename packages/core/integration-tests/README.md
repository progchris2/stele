# Core integration tests

These tests must exercise only `stele-core` and its declared dependencies.
They must not import application-owned database, Redis, OIDC, migration, or controller sources.

Run them separately with:

```bash
bun --bun vitest run packages/core/integration-tests
```

External services are not required by the current package-autonomy smoke test. Any future external prerequisite must be documented here and remain isolated from `test:unit`.
