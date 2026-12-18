# create-stele

Generate a class-based TypeScript HTTP API for Bun. The CLI runs on Bun even when you choose npm or pnpm to install dependencies.

## Quickstart

Install [Bun](https://bun.sh/) 1.4.2 or newer. Run these commands where `demo` does not exist. The module template includes a working route, and the flags skip all prompts.

```bash
bunx create-stele@1.0.1 demo --template module --package-manager bun --install
cd demo
bun run dev
```

The server listens on `127.0.0.1:4444` by default. In a second terminal, run

```bash
curl http://127.0.0.1:4444/hello/Stele
```

Expect `{"message":"Hello, Stele!"}`. Stop the server with Ctrl+C. If the port is busy, use `PORT=4500 bun run dev` and change the URL accordingly.

The published packages are [create-stele 1.0.1](https://www.npmjs.com/package/create-stele/v/1.0.1) and [stele-core 1.0.1](https://www.npmjs.com/package/stele-core/v/1.0.1). The generator uses `^1.0.1` for the core. To reproduce this edition exactly, run `bun add --exact stele-core@1.0.1` in the generated project and commit `bun.lock`.

## Choose a template

| Flag | Effect |
| --- | --- |
| `--template module` | Generate a module, route group, controller and injected greeting service. Try `/hello` or `/hello/Stele`. |
| `--template base` | Start with the application class, health endpoints, signal handling and an in-memory test. There is no greeting route. |
| `--package-manager bun`, `npm` or `pnpm` | Select the installer. |
| `--install` or `--no-install` | Install dependencies now or just write the project. |

Run `bunx create-stele@1.0.1` for interactive setup. The CLI prompts for missing choices and refuses an existing directory. If installation fails, it keeps the generated files. Fix registry access and rerun the installer in the project directory. Use `--help` or `--version` alone.

## Check the generated project

Run `bun run typecheck` and `bun test`. Both templates expose `GET /health/live` and `GET /health/ready`. Use `bun run routes` to list routes and `bun run openapi > openapi.json` to export the API contract without opening a port.

[English CLI guide](https://progchris2.github.io/stele/cli/) · [Guide en français](https://progchris2.github.io/stele/fr/cli/) · [Contributor setup](https://github.com/progchris2/stele/blob/develop/CONTRIBUTING.md)
