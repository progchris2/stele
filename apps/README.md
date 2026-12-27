# Stele 1.1.1 developer site

[English guide](website/src/content/docs/getting-started.md) · [Guide en français](website/src/content/docs/fr/getting-started.md) · [Examples](website/src/content/docs/examples.mdx) · [Local HTTP application](playground/src/application.ts)

Astro and Starlight generate two independent builds. The static documentation uses the GitHub Pages project path `/stele/`. The local version adds the interactive playground and serves requests with the published `stele-core@1.1.1`. Pagefind indexes English and French separately in each build.

## Release boundaries

The playground, examples and API reference use `stele-core@1.1.1`. The View examples use `stele-view@1.0.1`. Both homepages and the View guide show code from the published `create-stele@1.2.0` templates. The registration example uses a single [test file](playground/src/registration.test.ts) in both languages. The public site serves static files only.

The [View README test](website/tests/view-readme.spec.ts) type-checks its three examples, serves the Twig and Inertia pages in memory and checks the Web Component in Chromium.

The homepages link directly to the English and French View guides. The build checks both links. The manual Pages deployment is independent of npm approvals.

## Preview GitHub Pages

Use Bun 1.4.2 and Node.js 26 with npm. From the repository root, run

```sh
bun run site:install
bun run site:build
bun run site:preview
```

Open [the English site](http://127.0.0.1:4321/stele/) or [le site français](http://127.0.0.1:4321/stele/fr/). The output in `apps/website/dist/` contains the guides, search index, copyable TypeScript examples, expected JSON responses and a generated [OpenAPI document](http://127.0.0.1:4321/stele/api/openapi.json). There is no API server on GitHub Pages.

## Run the playground locally

After `bun run site:install`, run `bun run playground`. This builds `apps/website/dist-local/` and starts a Bun process on port 4545. Visit the [English](http://127.0.0.1:4545/playground/) or [French](http://127.0.0.1:4545/fr/playground/) playground. Use Ctrl+C to stop it. To reuse an existing local build, run `bun run playground:start`.

For live editing, stop both previews. Run `bun run --cwd apps/playground dev` in one terminal and `npm --prefix apps/website run dev` in another. Astro uses port 4321 at the domain root and forwards demo calls to port 4545. Search requires a built preview.

To run the same local site in Docker, stop any process using port 4545 and run

```sh
docker build -f apps/Dockerfile -t stele-docs:1.1.1 .
docker run --rm --read-only --cap-drop=ALL --security-opt=no-new-privileges -p 127.0.0.1:4545:4545 stele-docs:1.1.1
```

The playground accepts a name, a user ID or a JSON message. Each route points to a controller method. The browser cannot supply executable code or a target host.

## Maintain the guides

- Pair each article in `website/src/content/docs/` with the same slug under `fr/`. Keep links relative to the article and update the sidebar in `website/astro.config.mjs`.
- Keep the npm quickstart, minimum Bun version and expected greeting aligned across the READMEs and guides. The [guide checks](playground/scripts/guides.ts) also compare configuration defaults, the validation failure body and imports used by examples. The [quota check](../packages/core/scripts/verify-quota-guide.ts) exercises the published framework against a disposable Redis instance on Linux pull requests.
- Keep runnable TypeScript fences identical across languages. CI checks their types against the published package and executes them with Bun.
- The [examples component](website/src/components/VerifiedExample.astro) imports the actual route groups from `playground/src/`. CI compares visible code with the copy buttons in both languages, type-checks each program, executes it and checks the resulting status and response body. Review example changes as executable code.
- The reference reads the installed package's exports with TypeScript at build time. Update the version pin, source tag links, public symbol count, examples and release notes together when moving to another version. Update the CLI pin in `website/package.json` and the Core and View pins in `playground/package.json` along with their lockfiles.

## Verify both builds

```sh
bun run site:verify
(cd apps/website && npm exec -- playwright install chromium --only-shell)
bun run site:e2e
```

With Chrome installed, use `BROWSER_CHANNEL=chrome bun run site:e2e` to skip the Chromium download. Playwright starts and stops its own servers on loopback ports 4646 and 4647. Tests cover live requests, error recovery, static routes, search, language switching, copy controls and mobile navigation.

## Deploy the static site

1. Merge the reviewed documentation into `develop`. In the repository settings, choose **Pages → Build and deployment → Source → GitHub Actions**.
2. Open **Actions → Deploy GitHub Pages → Run workflow** and select `develop`. This manual workflow runs the same checks as CI and uploads only `apps/website/dist/`. Only the deployment job receives Pages write permissions.
3. Check the [English home](https://progchris2.github.io/stele/), [French examples](https://progchris2.github.io/stele/fr/examples/) and search after deployment.

Pushes and pull requests run checks without deploying. Site deployment is independent of npm tags, approvals and releases.
