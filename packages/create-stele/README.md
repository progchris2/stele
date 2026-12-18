# create-stele 1.1.1

Generate a class-based TypeScript API or web application for Bun. The CLI runs on Bun even when you choose npm or pnpm to install dependencies.

## Quickstart

Install [Bun](https://bun.sh/) 1.4.2 or newer. Run these commands where `demo` does not exist. The module template includes a working route, and the flags skip all prompts.

```bash
bunx create-stele@1.1.1 demo --template module --package-manager bun --install
cd demo
bun run dev
```

The server listens on `127.0.0.1:4444` by default. In a second terminal, run

```bash
curl http://127.0.0.1:4444/hello/Stele
```

Expect `{"message":"Hello, Stele!"}`. Stop the server with Ctrl+C. If the port is busy, use `PORT=4500 bun run dev` and change the URL accordingly.

These examples use [create-stele 1.1.1](https://www.npmjs.com/package/create-stele/v/1.1.1) and [stele-core 1.1.1](https://www.npmjs.com/package/stele-core/v/1.1.1) from npm. The four web templates also use [stele-view 1.0.1](https://www.npmjs.com/package/stele-view/v/1.0.1). Generated projects accept `stele-core@^1.0.1` and, for web apps, `stele-view@^1.0.0`. Commit `bun.lock` to keep the resolved versions.

## API templates

| Flag | Effect |
| --- | --- |
| `--template module` | Generate a module, route group, controller and injected greeting service. Try `/hello` or `/hello/Stele`. |
| `--template base` | Start with the application class, health endpoints, signal handling and an in-memory test. There is no greeting route. |
| `--package-manager bun`, `npm` or `pnpm` | Select the installer. |
| `--install` or `--no-install` | Install dependencies now or just write the project. |

Run `bunx create-stele@1.1.1` for interactive setup. The CLI prompts for missing choices and refuses an existing directory. If installation fails, it keeps the generated files. Fix registry access and rerun the installer in the project directory. Use `--help` or `--version` alone.

## Check the generated API

Run `bun run typecheck` and `bun test`. Both templates expose `GET /health/live` and `GET /health/ready`. Use `bun run routes` to list routes and `bun run openapi > openapi.json` to export the API contract without opening a port.

## Web templates

To try the notebook, stop any other server using port 4444 and run these commands from a new directory.

```sh
bunx create-stele@1.1.1 notes --template twig --package-manager bun --install
cd notes
bun run dev
```

| Flag | Generated application |
| --- | --- |
| `--template twig` | HTML notebook with Twig inheritance and a Web Component counter |
| `--template inertia-vue` | Inertia agenda with Vue 3 |
| `--template inertia-react` | Inertia agenda with React 19 |
| `--template inertia-svelte` | Inertia agenda with Svelte 5 |

Visit [the local app](http://127.0.0.1:4444/). Use `bun run dev:assets` in another terminal to rebuild client assets on changes. Use `bun run test` to build assets before testing. All templates expose the same health endpoints.

## Verify the packaged CLI

From the repository root, run `bun run packages/create-stele/scripts/verify-scaffold.ts --packed-cli` to install the local archives in temporary directories and test typing, signal handling and deployment on loopback. Registry installation with npm and pnpm requires separate verification.

[English CLI guide](https://progchris2.github.io/stele/cli/) · [Guide en français](https://progchris2.github.io/stele/fr/cli/) · [Contributor setup](https://github.com/progchris2/stele/blob/develop/CONTRIBUTING.md) · [MIT license](LICENSE)
