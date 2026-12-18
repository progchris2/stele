---
title: "Example applications"
description: "Trace three requests in the playground and explore two independent applications using SQLite and Redis."
---

## Experiment without installing anything

Open the [playground](/playground/). Each tab shows the TypeScript class behind the endpoint. Use fictional data. Only the displayed request is sent. The source is read-only and the server never evaluates visitor code.

| Example | Success | Failure to try |
| --- | --- | --- |
| Greeting | Enter `Zoé` to exercise URL encoding | `Ada!` is rejected with 400 |
| User | `2` returns Grace Hopper through an injected service | `42` returns 404 |
| Validation | Surround a word with spaces to see trimming | `Hi` is too short and produces 400 |

## Atelier · SQLite reservations

[Atelier](https://github.com/progchris2/stele/tree/core-v1.0.1/pilots/atelier) coordinates room bookings. Follow a booking through the controller into the calendar service. Compare the response to a retry with the same idempotency key and a second booking for an occupied slot. A conflict is a business outcome. The pilot groups concurrent writes into bounded transactions.

## Vigie · Redis event stream

[Vigie](https://github.com/progchris2/stele/tree/core-v1.0.1/pilots/vigie) stores readings and serves a stream of server-sent events. Read the history and feed services together. Observe how the consumer resumes with `Last-Event-ID`, how the retention window limits replay and how the stream ends on shutdown.

## Reproduce the pilot checks

From the repository root with Bun and Docker running, follow the [pilot prerequisites](https://github.com/progchris2/stele/blob/core-v1.0.1/pilots/README.md) to cache the pinned Redis image. Then run the commands below. Each pilot installs the local framework archive in isolation.

```bash
bun install --frozen-lockfile
bun run pilots:prepare
bun run pilots:verify
```
