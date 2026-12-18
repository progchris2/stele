FROM oven/bun@sha256:9114c058aeae42162ee16dd5084b95fe9473970bb6bcb5b232ab1630f0546895
WORKDIR /work
ADD atlas-*.tgz ./
RUN chown -R bun:bun atlas
USER bun
RUN cd atlas && bun install --ignore-scripts --frozen-lockfile
COPY packages/ ./packages/
ENTRYPOINT ["bun", "packages/core/scripts/atlas-load.ts"]
