FROM oven/bun@sha256:9114c058aeae42162ee16dd5084b95fe9473970bb6bcb5b232ab1630f0546895
WORKDIR /work
RUN mkdir -p /data dist/pilots && chown bun:bun /data dist/pilots
ADD atelier-*.tgz vigie-*.tgz ./
RUN chown -R bun:bun atelier vigie
USER bun
RUN cd atelier && bun install --ignore-scripts --frozen-lockfile && \
    cd ../vigie && bun install --ignore-scripts --frozen-lockfile
COPY packages/ ./packages/
COPY SHA256SUMS ./
ENTRYPOINT ["bun", "packages/core/scripts/pilot-load.ts", "--prepared", "--queue"]
