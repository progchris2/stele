---
title: "CLI reference"
description: "Build an API, Twig notebook or Inertia agenda with create-stele 1.2.0."
---

Use `bunx create-stele@1.2.0` to answer prompts interactively. To automate creation, provide the project name, template, package manager and installation flag.

```bash
bunx create-stele@1.2.0 starter --template base --package-manager bun --no-install
cd starter
bun install
```

## Optional packages

ORM includes Database. Combine it with MongoDB and View in a new project. See [persistence](../persistence/) to configure connections.

```bash
bunx create-stele@1.2.0 inventory --template module --with orm,mongodb,view --package-manager bun --install
```

## Options

| Argument | Effect |
| --- | --- |
| `project` | New directory, 1–64 lowercase letters, digits or internal hyphens |
| `--template base` | Application, health checks, signal handling and tests |
| `--template module` | Also adds HelloModule, routes, controller and service |
| `--template twig` | Twig notebook with a Web Component counter |
| `--template inertia-vue` | Inertia agenda with Vue 3 |
| `--template inertia-react` | Inertia agenda with React 19 |
| `--template inertia-svelte` | Inertia agenda with Svelte 5 |
| `--with` | Select `database`, `orm`, `mongodb` or `view`. Repeat the flag or separate names with commas |
| `--package-manager` | Select `bun`, `npm` or `pnpm` to install dependencies |
| `--install` / `--no-install` | Install now or only generate files |
| `--help` / `-h` | Print usage without creating a directory |
| `--version` / `-v` | Print the generator version |

Use the last two flags individually. Bun runs the CLI and the application regardless of the installer. Existing directories are refused. If installation fails, keep the generated files, resolve registry access and install from inside the project.

## API projects (base and module)

The entry point `main.ts` starts `src/Application.ts` and handles shutdown. The module template adds `src/modules/hello/`. Use `inspect.ts` via the following scripts.

```bash
bun run typecheck
bun test
bun run routes
bun run openapi > openapi.json
bun run dev
```

The application and CLI have independent versions. Updating the generator leaves existing apps untouched. To upgrade one, review the [migration guide](../migration/).

## Web templates

All four web templates add [Stele View](../view/) to Core. The examples use `stele-core@1.1.1` and `stele-view@1.0.1`. Try the Vue agenda with these commands.

```sh
bunx create-stele@1.2.0 agenda --template inertia-vue --package-manager bun --install
cd agenda
bun run dev
```

Open [the agenda](http://127.0.0.1:4444/). Run `bun run typecheck` and then `bun run test` inside the project. The test script builds the browser assets first.
