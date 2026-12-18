---
title: "Getting started"
description: "Create a Stele 1.0.1 app, run your first request and verify your installation."
---

Stele is an HTTP framework for **Bun and TypeScript**. You wire a route to a controller method, declare dependencies on classes and let the application manage their lifetime. Start with the [playground](/playground/) if you want to send a request before installing anything.

## Create a project

Install [Bun](https://bun.sh/) 1.4.2 or newer. Run these commands in a directory where `demo` does not exist. The explicit flags skip all prompts.

```bash
bun --version
bunx create-stele@1.0.1 demo --template module --package-manager bun --install
cd demo
bun run typecheck
bun test
```

The generated manifest accepts compatible releases starting at `stele-core@^1.0.1`. To reproduce this edition exactly, run `bun add --exact stele-core@1.0.1` and keep `bun.lock` in version control.

## Send a request

Start the watch process with `bun run dev`. In a second terminal, call the example endpoint.

```bash
curl http://127.0.0.1:4444/hello/Stele
```

The response is `{"message":"Hello, Stele!"}`. Change the name in the path, then edit the greeting in `src/modules/hello/hello.service.ts`. Bun restarts the server when you save. Use Ctrl+C to stop it.

## Already have a Bun project?

Run `bun add --exact stele-core@1.0.1` and follow [Your first API](/first-api/). All public classes come from the package root.

## Troubleshooting

- **Port busy** — start with `PORT=4500 bun run dev` and use port 4500 in the URL.
- **404 on /hello** — the `base` template only includes health endpoints. Try `/health/ready` or use `module`.
- **Missing command** — run `bun install` in the generated directory and check `bun --version`.
