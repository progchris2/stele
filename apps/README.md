# Stele 1.0.1 developer site

[English guide](website/src/content/docs/getting-started.md) · [Guide en français](website/src/content/docs/fr/getting-started.md) · [API](playground/src/application.ts) · [Playground](website/src/components/Playground.astro)

Astro and Starlight build the English site at `/` and French at `/fr/`. Pagefind indexes the two languages independently. One Bun process serves the resulting files and the playground over the same origin. The playground installs the published `stele-core@1.0.1` from its own lockfile. Neither application is an npm release target.

## Run locally

Use Bun 1.4.2 and Node.js 26 with npm. From the repository root, run

```sh
bun run site:install
bun run site:build
bun run site:preview
```

Open [the English site](http://127.0.0.1:4545/), [le site français](http://127.0.0.1:4545/fr/) or [the playground](http://127.0.0.1:4545/playground/). Port 4444 stays available for the applications in the guides. After rebuilding, restart the preview to refresh the asset list and content security policy.

For live editing, stop the preview. In one terminal run `bun run --cwd apps/playground dev` and in a second run `npm --prefix apps/website run dev`. Astro listens on port 4321 and forwards demo calls to port 4545. Search requires a built preview. Rebuild and restart after changing the reference package.

## Maintain the guides

- Pair each article in `website/src/content/docs/` with the same slug under `fr/`. Update the sidebar in `website/astro.config.mjs`. Localized links use the same path with an explicit French prefix.
- Keep runnable TypeScript fences identical across languages. The verifier extracts them, checks their types against the published package and executes them locally. Review changes to examples as executable code.
- The API reference reads the installed package's exports with TypeScript at build time. Update the version pin, source tag links, public symbol count, examples and release notes together when moving to another version. The home walkthrough uses the repository CLI templates.
- The playground displays its actual TypeScript source. It accepts a name, an ID or a JSON message. There is no code evaluation, database or selectable target host. Use fictional input. Rate limits use process-local counters. Behind a reverse proxy, account for shared client IPs and configure traffic limits at the edge.
- `GET /api/openapi.json` describes the three live examples. `GET /health/live` and `GET /health/ready` serve the orchestrator. `/api/` itself is the static class reference.

## Verify

```sh
bun run site:verify
cd apps/website
npm exec -- playwright install chromium --only-shell
cd ../..
bun run site:e2e
```

Alternatively use `BROWSER_CHANNEL=chrome bun run site:e2e` with an installed Chrome. Playwright starts and stops its own server on loopback port 4646. The CI workflow checks the API, both translations, executable examples, search, mobile navigation, copy controls and HTTP success and failure cases. It has read-only repository permissions.

## Deploy as one container

Use a dedicated origin at the domain root. Give the build and runtime the same `SITE_URL`, including the scheme and nonstandard port. Astro uses it for canonical URLs and the sitemap. The API uses the origin to validate browser requests. Keep the public TLS endpoint and certificate management at the reverse proxy. Serving only the static files requires a separate upstream for the three demo endpoints, OpenAPI and health checks.

```sh
docker build -f apps/Dockerfile --build-arg SITE_URL=http://127.0.0.1:4545 -t stele-site:1.0.1 .
docker run --rm --read-only --cap-drop=ALL --security-opt=no-new-privileges \
  -p 127.0.0.1:4545:4545 stele-site:1.0.1
```

For a release candidate, set the repository variable `SITE_URL` to the intended public origin, then dispatch **CI** on the reviewed branch. The manual run additionally builds and tests the Docker image and retains a compressed image with a SHA-256 checksum for seven days. It does not publish an image or change a public host. After downloading and extracting the artifact, verify it with `shasum -a 256 -c stele-site.sha256`, then use `docker load -i stele-site.tar.gz`. The GitHub runner builds a Linux amd64 image. For ARM64 build locally on the target architecture.

Route traffic only after the readiness probe succeeds. Verify the French home, search and a message POST through the intended public origin. Keep the previous image until those checks pass. To roll back, restore the previous image and its matching origin settings.
