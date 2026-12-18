---
title: "CLI reference"
description: "Generate a minimal app or a complete module with create-stele 1.0.1."
---

Use `bunx create-stele@1.0.1` to answer prompts interactively. To automate creation, provide the project name and all three choices.

```bash
bunx create-stele@1.0.1 inventory --template base --package-manager bun --no-install
cd inventory
bun install
```

## Options

| Argument | Effect |
| --- | --- |
| `project` | New directory, 1–64 lowercase letters, digits or internal hyphens |
| `--template base` | Application, health checks, signal handling and tests |
| `--template module` | Also adds HelloModule, routes, controller and service |
| `--package-manager` | Select `bun`, `npm` or `pnpm` to install dependencies |
| `--install` / `--no-install` | Install now or only generate files |
| `--help` / `-h` | Print usage without creating a directory |
| `--version` / `-v` | Print the generator version |

Use the last two flags individually. Bun runs the CLI and the application regardless of the installer. Existing directories are refused. If installation fails, keep the generated files, resolve registry access and install from inside the project.

## Generated project

The entry point `main.ts` starts `src/Application.ts` and handles shutdown. The module template adds `src/modules/hello/`. Use `inspect.ts` via the following scripts.

```bash
bun run typecheck
bun test
bun run routes
bun run openapi > openapi.json
bun run dev
```

The application and CLI have independent versions. Updating the generator leaves existing apps untouched. To upgrade one, review the [migration guide](../migration/).

## Web templates in the 1.1.0 candidate

From a repository checkout, follow the [Stele View guide](../view/) to try `twig`, `inertia-vue`, `inertia-react` and `inertia-svelte`. These four templates require the local candidate archives until publication. The 1.0.1 quickstart above supports `base` and `module`.
