# Contributing to Stele

Use Bun 1.4.2 for the reference run. From the repository root, install with `bun install --frozen-lockfile`. Use `bun run test:app` for application work and `bun run test:tooling` for qualification scripts. Run `bun run verify` and `git diff --check` before proposing a change. Archive verification needs local ports and registry access.

## Branches

Start work from `origin/develop` and open a pull request against `develop`. Leave the release checkboxes empty. Writers can merge after Linux and macOS quality checks pass. Both permanent branches require pull requests and disallow force pushes and deletion.

Only `progchris2` can merge the repository’s own `develop` into `main`. Select the packages to release in the release pull request description. The release plan and pilot load checks must also pass. Use a merge commit and keep `develop` after merging.

The required `Pilot load` check exercises both pilots up to 400 requests per second each. Use `bun run pilots:load --queue --smoke` to reproduce it. Run the [local OrbStack benchmarks](pilots/README.md#benchmarks-locaux-avec-orbstack) for stress and endurance. Keep the same machine and settings for comparisons.

## Code and review

- Application extensions inherit from the public classes in `stele-core`. Register methods by name, never by passing a handler callback. Use constructor injection and keep mutable request state on the context.
- Include a failing regression test for bug fixes. Changes to exported types need positive and negative consumer checks in `packages/core/scripts/verify-package.ts`. Check the installed archive independently of workspace aliases.
- For a public API change, update the package README, migration notes, changelog and relevant templates. Keep historical evidence immutable and give new measurements their own report.
- Use minimal reproductions. Remove private data, credentials and environment files. Use the [security policy](SECURITY.md) for private findings.

For Stele View, run `bun run view:prepare` before importing Twig directly from a checkout. The build prepares the runtime from the locked Twing distribution. `bun run view:verify` installs the three archives and checks four independent generated applications. Run `BROWSER_CHANNEL=chrome bun run view:browser` with local Chrome for the browser checks. Run `bun run view:bench` separately to measure local HTTP throughput.

## Maintenance and releases

The contributor provides the reproduction and change. A reviewer checks the public contract and failure cases. The release maintainer verifies the candidate checksums, rollback and compatibility. The repository owner designates these people before opening public support.

The packages have independent versions and tags (`core-vX.Y.Z`, `create-stele-vX.Y.Z` and `stele-view-vX.Y.Z`). Within 1.x, patch releases fix compatible behavior and minor releases add compatible APIs. Breaking changes require a major version and migration instructions. The public contract consists of the root exports, documented package subpaths, documented CLI and documented behavior. Internal paths and historical qualification scripts can change.

Use `bun run release:local` for a local candidate. It checks dependency advisories, runs the test pipeline, verifies consumers and measures an installed application. Use `bun run qualify:deployment` with the pinned Docker image for the loopback rollback test. See the [qualification protocol](docs/qualification-1.0.md). The [release workflow](docs/publication.md) supports manual rehearsals. After a release pull request merges, a successful qualification creates a new tag and GitHub release for each selected package. Each npm submission requires a separate manual workflow run and human approval on npm with 2FA.

Before publishing a package to npm, confirm maintainer coverage, a private reporting channel, external pilot feedback and a successful remote workflow. The repository owner separately authorizes public distribution.
