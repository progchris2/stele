import {
  type OperationBinding,
  OperationError,
  type TransportDefinition,
  type TransportHost,
} from "../../index";

export const hostname = "127.0.0.1";

export function listener(
  name: string,
  {
    operations = [],
    port = 0,
    beforeOpen,
    afterBind,
    afterClose,
  }: {
    operations?: readonly OperationBinding[];
    port?: number;
    beforeOpen?: (host: TransportHost) => Promise<void>;
    afterBind?: () => Promise<void>;
    afterClose?: () => void;
  } = {},
) {
  const runs: {
    host: TransportHost;
    port: number;
    close: () => Promise<void>;
    closed: Promise<void>;
  }[] = [];
  const definition: TransportDefinition = {
    name,
    manifest: { name, version: "1.0.0", coreRange: "*" },
    endpoint: { kind: "listener", port },
    operations,
    create(host) {
      let server: ReturnType<typeof Bun.serve> | undefined;
      const closed = Promise.withResolvers<void>();
      async function close() {
        await server?.stop(true);
        server = undefined;
        closed.resolve();
      }
      return {
        async open() {
          await beforeOpen?.(host);
          if (host.mode === "memory") return;
          server = Bun.serve({
            hostname,
            port,
            async fetch(request) {
              const input = new URL(request.url).pathname.slice(1);
              try {
                const value = await host.dispatch("read", input, {
                  signal: request.signal,
                });
                return new Response(String(value));
              } catch (error) {
                const unavailable =
                  error instanceof OperationError &&
                  error.code === "unavailable";
                return new Response(null, { status: unavailable ? 503 : 400 });
              }
            },
          });
          runs.push({
            host,
            port: server.port!,
            close,
            closed: closed.promise,
          });
          await afterBind?.();
        },
        // Leave the socket open until close() to exercise Core's admission gate.
        withdraw() {},
        async close() {
          await close();
          afterClose?.();
        },
        hasPendingWork: () => !!server,
      };
    },
  };
  return { definition, runs };
}
