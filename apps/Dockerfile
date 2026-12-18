# Build with the same published framework and lockfiles as the developer site.
FROM oven/bun@sha256:9114c058aeae42162ee16dd5084b95fe9473970bb6bcb5b232ab1630f0546895 AS api
WORKDIR /app/apps/playground
COPY apps/playground/package.json apps/playground/bun.lock ./
RUN bun install --production --frozen-lockfile --ignore-scripts
COPY apps/playground/src ./src
COPY apps/playground/main.ts ./

FROM node@sha256:dbaa92e5758cbbcf85d65d5403fdb530fe3442cbe8c6dbfb7ef23365450d5070 AS docs
WORKDIR /app/apps/website
ENV ASTRO_TELEMETRY_DISABLED=1
COPY apps/website/package.json apps/website/package-lock.json ./
RUN npm ci --no-fund --no-audit --ignore-scripts
COPY --from=api /app/apps/playground ../playground
COPY packages/create-stele/src/template.ts ../../packages/create-stele/src/template.ts
COPY packages/create-stele/package.json ../../packages/create-stele/
COPY packages/create-stele/templates ../../packages/create-stele/templates
COPY apps/website/astro.config.mjs apps/website/tsconfig.json ./
COPY apps/website/public ./public
COPY apps/website/src ./src
COPY apps/website/scripts ./scripts
RUN npm run build:local && npm run test:local

FROM api AS production
COPY --from=docs /app/apps/website/dist-local ../website/dist-local
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4545
USER bun
EXPOSE 4545
HEALTHCHECK --interval=30s --start-period=5s --timeout=3s CMD ["bun", "-e", "const r = await fetch('http://127.0.0.1:' + process.env.PORT + '/health/ready'); process.exit(r.ok ? 0 : 1)"]
CMD ["bun", "main.ts", "--site"]
