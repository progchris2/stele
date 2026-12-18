---
title: "Deployment and lifecycle"
description: "Start a Bun container, probe its availability, observe it and stop it cleanly."
---

From a project generated with the Bun installer, keep `bun.lock`, `package.json`, `main.ts` and `src/` together. The example runs the generated application under the unprivileged user in the Bun image.

```dockerfile
FROM oven/bun:1.4.2
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --production --frozen-lockfile --ignore-scripts
COPY src/ ./src/
COPY main.ts ./
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4444
USER bun
EXPOSE 4444
CMD ["bun", "main.ts"]
```

## Start and verify

```bash
docker build -t stele-demo .
docker run --rm -d --name stele-demo -p 127.0.0.1:4444:4444 stele-demo
curl --fail http://127.0.0.1:4444/health/ready
docker stop --time 45 stele-demo
```

The service listens on every interface inside the container. Docker exposes only the local port in this example. Put a TLS endpoint in front of public traffic and configure the allowed browser [origins](../configuration/).

## Readiness and liveness

- `GET /health/live` checks liveness. `GET /health/ready` indicates whether the process can receive traffic. Turn off both with `health: false`.
- Implement `Probe.check()` with a bounded dependency check that returns true on success. Declare its class in `probes`. The default probe budget is 750 ms with a 250 ms cache.
- Override `protected acceptsTraffic()` to withdraw the instance under application-specific conditions. Observe `app.metrics` or use a private metrics listener.

## Rolling update

Start the replacement, wait for readiness and run a business request. If it fails, keep routing to the previous image. Otherwise switch traffic, send SIGTERM to the old process and allow enough time for shutdown. The generated entry point calls `stop()`.

Readiness is withdrawn first. Consumers of long-lived streams should observe `ctx.draining`. The default startup budget is 30 s. The shutdown budget is 10 s per applicable phase with separate resource cleanup. If `hasPendingWork()` stays true after a timeout, wait for completion and retry `stop()` before restarting. A process supervisor must handle work that never settles.
