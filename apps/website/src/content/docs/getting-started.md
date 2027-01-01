---
title: "Getting started"
description: "Create a Stele 1.2.0 app, run your first request and verify your installation."
---

Stele is an HTTP framework for **Bun and TypeScript**. You wire a route to a controller method, declare dependencies on classes and let the application manage their lifetime. Browse the [examples and expected outputs](../examples/) before you install anything.

## Create a project

Install [Bun](https://bun.sh/) 1.4.2 or newer. Run these commands in a directory where `demo` does not exist. The explicit flags skip all prompts.

```bash
bunx create-stele@1.3.0 demo --template module --package-manager bun --install
cd demo
bun run dev
```

This guide uses [create-stele 1.3.0](https://www.npmjs.com/package/create-stele/v/1.3.0) and [stele-core 1.2.0](https://www.npmjs.com/package/stele-core/v/1.2.0) from npm. The [web templates](../view/) add [stele-view 1.0.1](https://www.npmjs.com/package/stele-view/v/1.0.1). Templates use `stele-core@^1.0.1` by default and `stele-core@^1.1.1` with [SQL, ORM or MongoDB](../persistence/). View uses the range `stele-view@^1.0.0`. Commit `bun.lock` to keep the installed versions.

To start with ports and adapters, use the [hexagonal template](../cli/#hexagonal-api). It requires `stele-core@^1.2.0` with or without persistence.

## Send a request

The server listens on `127.0.0.1:4444` by default. In a second terminal, call the example endpoint.

```bash
curl http://127.0.0.1:4444/hello/Stele
```

The response is `{"message":"Hello, Stele!"}`. Change the name in the path, then edit the greeting in `src/modules/hello/hello.service.ts`. Bun restarts the server when you save. Use Ctrl+C to stop it. Run `bun run typecheck` and `bun test` inside `demo`.

## Already have a Bun project?

Run `bun add --exact stele-core@1.2.0` and follow [Your first API](../first-api/). Import HTTP classes from `stele-core`.

## Troubleshooting

- **Port busy** — start with `PORT=4500 bun run dev` and use port 4500 in the URL.
- **404 on /hello** — the `base` template only includes health endpoints. Try `/health/ready` or use `module`.
- **Missing command** — run `bun install` in the generated directory and check `bun --version`.
