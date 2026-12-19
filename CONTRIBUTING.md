# Contributing to Stele

Use Bun 1.4.2 for the reference run. From the repository root, install with `bun install --frozen-lockfile`. Use `bun run test:app` for application work and `bun run test:tooling` for qualification scripts. Run `bun run verify` and `git diff --check` before proposing a change. Archive verification needs local ports and registry access.

Run `bun run test:persistence` with Docker for the same SQLite, PostgreSQL, MySQL and MongoDB checks as Linux CI. The script starts disposable servers on loopback, creates separate SQL catalogs for migration tests and stops its containers on exit. Pass `--measure` to rerun the persistence review diagnostics as well.

## Branches

Start work from `origin/develop` and open a pull request against `develop`. Leave the release checkboxes empty. Writers can merge after Linux and macOS quality checks pass. Both permanent branches require pull requests and disallow force pushes and deletion.

Only `progchris2` can merge the repository’s own `develop` into `main`. Select the packages to release in the release pull request description. The release plan and pilot load checks must also pass. Use a merge commit and keep `develop` after merging.

After all selected GitHub releases succeed, Actions starts one `publish.yml` run on `main` per selected package. Each run verifies the archive and submits it for [manual npm review](docs/publication.md#approbation-sur-npm) using a stage-only trusted publisher. Approve each version separately with 2FA. A release rehearsal never submits a package.

The required `Pilot load` check exercises Atelier and Vigie up to 400 requests per second each. Use `bun run pilots:load --queue --smoke` to reproduce it. Run the [local OrbStack benchmarks](pilots/README.md#benchmarks-locaux-avec-orbstack) for stress and endurance. Keep the same machine and settings for comparisons.

The Linux pull request job checks all three standalone archives with `bun run pilots:verify`. [Atlas](pilots/atlas/README.md) uses synthetic hotel reports. Run `bun run benchmark:atlas` locally to measure single reports, full exports, pagination and mixed traffic under a separate CPU and memory limit.

## Code and review

- Application extensions inherit from the public classes in `stele-core`. Register methods by name, never by passing a handler callback. Use constructor injection and keep mutable request state on the context.
- Include a failing regression test for bug fixes. Changes to exported types need positive and negative consumer checks in `packages/core/scripts/verify-package.ts`. Check the installed archive independently of workspace aliases.
- For a public API change, update the package README, migration notes, changelog and relevant templates. Keep historical evidence immutable and give new measurements their own report.
- Use minimal reproductions. Remove private data, credentials and environment files. Use the [security policy](SECURITY.md) for private findings.

For Stele View, run `bun run view:prepare` before importing Twig directly from a checkout. The build prepares the runtime from the locked Twing distribution. `bun run view:verify` installs the three archives and checks four independent generated applications. Run `BROWSER_CHANNEL=chrome bun run view:browser` with local Chrome for the browser checks. Run `bun run view:bench` separately to measure local HTTP throughput.

## Maintenance and releases

The contributor provides the reproduction and change. A reviewer checks the public contract and failure cases. The release maintainer verifies the candidate checksums, rollback and compatibility. The repository owner designates these people before opening public support.

The packages have independent versions and tags (`core-vX.Y.Z`, `create-stele-vX.Y.Z`, `stele-view-vX.Y.Z`, `stele-database-vX.Y.Z`, `stele-orm-vX.Y.Z` and `stele-mongodb-vX.Y.Z`). Within 1.x, patch releases fix compatible behavior and minor releases add compatible APIs. Breaking changes require a major version and migration instructions. The public contract consists of the root exports, documented package subpaths, documented CLI and documented behavior. Internal paths and historical qualification scripts can change.

For the first persistence release, ship `stele-database` before selecting `stele-orm` in a later release PR. The ORM requires compatible Core and Database versions already available from npm. MongoDB can ship independently. Release `create-stele` 1.2.0 once all three extensions can be installed from npm. The [qualification checks](docs/publication.md#qualifier-les-paquets-de-persistance) test generated projects with local archives during rehearsals. Check the [first publication procedure](docs/publication.md#initialisation-dun-nouveau-nom) for each new name.

Use `bun run release:local` for a local candidate. It checks dependency advisories, runs the test pipeline, verifies consumers and measures an installed application. Use `bun run qualify:deployment` with the pinned Docker image for the loopback rollback test. See the [qualification protocol](docs/qualification-1.0.md). The [release workflow](docs/publication.md) supports manual rehearsals. After a release pull request merges, a successful qualification creates a new tag and GitHub release for each selected package. GitHub Actions submits each package for review via OIDC. A maintainer approves each version separately on npm with 2FA.

Before publishing a package to npm, confirm maintainer coverage, a private reporting channel, external pilot feedback and a successful remote workflow. The repository owner separately authorizes public distribution.

## Run the checkout instead of the published packages

The public [quickstart](docs/getting-started.md) installs from npm. To test changes to both packages together, run the following from the repository root with Bun 1.4.2 and an unused `demo` directory name. The local dependency is for development only.

```bash
bun install --frozen-lockfile
bun run packages/create-stele/bin/create-stele.ts demo --template module --package-manager bun --no-install
cd demo
bun pm pkg set "dependencies.stele-core=file:../packages/core"
bun install
bun run typecheck
bun test
bun run routes
bun run openapi > openapi.json
bun run dev
```

From another terminal, `curl http://127.0.0.1:4444/hello/Stele` should return `{"message":"Hello, Stele!"}`. Stop with Ctrl+C. Keep the generated project out of the commit.

## Documentation checks

Write the English source in `apps/website/src/content/docs` and update its matching French page in `fr/`. Keep TypeScript snippets identical. The root and npm READMEs are independent Markdown files. Keep the three-command installation block aligned across them, the getting-started guides and the homepage. Preserve the reviewed runtime fixtures when editing the core README. Pin the published Core and View packages in `apps/playground` and the CLI in `apps/website`. Update both lockfiles. Label candidate-only changes explicitly.

With Bun 1.4.2 and Node.js 26, run `bun run site:install` then `bun run site:verify` from the root. Use `bun run site:preview` for the public build at `http://127.0.0.1:4321/stele/`, or `bun run playground` for the local API at `http://127.0.0.1:4545/`. See the [site guide](apps/README.md) for browser tests. In `benchmarks/http`, install with `bun install --frozen-lockfile --ignore-scripts` and run `bun verify.ts` to validate the [benchmark report](benchmarks/http/pipeline-1.1.0.md) against saved samples.

The Linux pull request job also runs `bun run packages/core/scripts/verify-quota-guide.ts` with the pinned Redis image from the pilot setup. It checks two listeners against one disposable counter. Run `bun run site:install` first and pull the Redis image listed in the [pilot instructions](pilots/README.md).

The [verification history](docs/verification.md), [project notes](docs/suivi.md), [December audit](docs/audit-stele-2026-12-17.md) and [pilot report](docs/pilotes-1.0.0.md) are historical records. See [the full pilot campaign](docs/charge-pilotes-1.0.0.md) for load and endurance methodology.
