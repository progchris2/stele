import {
  Application,
  ConfigService,
  Controller,
  InMemoryLoggerAdapter,
  operation,
  OperationHandler,
  RouteGroup,
  type OperationContext,
  type Router,
} from "stele-core";
import { tcp } from "stele-tcp";
import { connectTcp } from "stele-tcp/client";
import { udp } from "stele-udp";
import { openUdp } from "stele-udp/client";
import { expect, it, onTestFinished, vi } from "vitest";

const hostname = "127.0.0.1";
const echo = { name: "echo", parseInput: String, parseOutput: String };

function checkTcpReleased(port: number) {
  expect(port).toBeGreaterThan(0);
  Bun.listen({ hostname, port, exclusive: true, socket: { data() {} } }).stop(
    true,
  );
}

function fixture(udpPort = 0) {
  const ports = { tcp: 0, udp: 0 };
  const httpStarted = Promise.withResolvers<void>();
  const tcpStarted = Promise.withResolvers<OperationContext>();
  const udpStarted = Promise.withResolvers<OperationContext>();
  const finish = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const calls: string[] = [];
  class Page extends Controller {
    async read() {
      calls.push("http");
      httpStarted.resolve();
      await finish.promise;
      return new Response("ok");
    }
  }
  class Routes extends RouteGroup {
    register(router: Router) {
      router.get("/", Page, "read");
    }
  }
  class Echo extends OperationHandler<string, string> {
    async handle(input: string, ctx: OperationContext) {
      calls.push(input);
      tcpStarted.resolve(ctx);
      await finish.promise;
      return input;
    }
  }
  class Record extends OperationHandler<string, void> {
    async handle(input: string, ctx: OperationContext) {
      calls.push(input);
      udpStarted.resolve(ctx);
      // A deliberately uncooperative handler keeps its scope until it finishes.
      await release.promise;
    }
  }
  class App extends Application {
    override readonly groups = [Routes];
  }
  const app = new App({
    config: new ConfigService({ HOST: hostname, METRICS_PORT: "0" }),
    logger: new InMemoryLoggerAdapter("error"),
    shutdownTimeoutMs: 300,
    transports: [
      tcp({
        name: "tcp",
        port: 0,
        onBound: (bound) => (ports.tcp = bound),
        authenticate: "public",
        operations: [
          operation({
            name: echo.name,
            parse: String,
            handler: Echo,
            access: "public",
          }),
        ],
      }),
      udp({
        name: "udp",
        port: udpPort,
        onBound: (bound) => (ports.udp = bound),
        authenticate: "public",
        operations: [
          operation({
            name: echo.name,
            parse: String,
            handler: Record,
            access: "public",
          }),
        ],
      }),
    ],
  });
  onTestFinished(async () => {
    finish.resolve();
    release.resolve();
    await app.stop();
  });
  return {
    app,
    ports,
    calls,
    httpStarted,
    tcpStarted,
    udpStarted,
    finish,
    release,
  };
}

// Retain the actual Bun callbacks to reproduce a late packet or a lost listener.
async function listen(app: Application) {
  const observed = vi.spyOn(Bun, "udpSocket");
  try {
    await app.listen(0);
    const options = observed.mock
      .calls[0]![0] as unknown as Bun.udp.SocketOptions<"buffer">;
    const socket = (await observed.mock.results[0]!
      .value) as Bun.udp.Socket<"buffer">;
    return { socket, handler: options.socket! };
  } finally {
    observed.mockRestore();
  }
}

it("rolls back mixed listeners and drains under load", async () => {
  const owner = await Bun.udpSocket({ hostname, port: 0 });
  const {
    app,
    ports,
    calls,
    httpStarted,
    tcpStarted,
    udpStarted,
    finish,
    release,
  } = fixture(owner.port);
  try {
    await expect(app.listen(0)).rejects.toMatchObject({ code: "EADDRINUSE" });
    expect(await app.ready()).toBe(false);
    expect(app.hasPendingWork()).toBe(false);
    expect(ports.udp).toBe(0);
    checkTcpReleased(ports.tcp);
  } finally {
    owner.close();
  }

  const { socket, handler } = await listen(app);
  expect(await app.ready()).toBe(true);
  const httpPort = app.port!;
  const client = await connectTcp({ port: ports.tcp });
  onTestFinished(() => client.close());
  const sender = await openUdp({ port: ports.udp });
  onTestFinished(() => sender.close());
  const url = `http://${hostname}:${httpPort}/`;
  const response = fetch(url, { signal: AbortSignal.timeout(2_000) }).then(
    (res) => res.text(),
  );
  const reply = client.call(echo, "tcp");
  await sender.send(echo, "udp");
  const [udpCtx, tcpCtx] = await Promise.all([
    udpStarted.promise,
    tcpStarted.promise,
    httpStarted.promise,
  ]);
  const stop = app.stop();
  expect(app.stop()).toBe(stop);
  const stopped = expect(stop).rejects.toThrow("still pending");
  expect(await app.ready()).toBe(false);
  for (const ctx of [tcpCtx, udpCtx]) {
    expect(ctx.draining.aborted).toBe(true);
    expect(ctx.signal.aborted).toBe(false);
  }
  expect(socket.closed).toBe(true);
  await expect(app.fetch(new Request(url))).rejects.toThrow(/running/);
  await expect(client.call(echo, "late")).rejects.toMatchObject({
    code: "unavailable",
  });
  handler.data!(
    socket,
    Buffer.from(
      JSON.stringify({
        v: 1,
        type: "datagram",
        operation: "echo",
        input: "late",
      }),
    ),
    42,
    hostname,
    { truncated: false, ipv6: false },
  );
  expect(app.metrics).toContain(
    'stele_transport_rejected_total{transport="udp"} 1\n',
  );
  finish.resolve();
  await expect(response).resolves.toBe("ok");
  await expect(reply).resolves.toBe("tcp");
  await stopped;
  expect(udpCtx.signal.aborted).toBe(true);
  expect(app.hasPendingWork()).toBe(true);
  expect(app.metrics).toContain('stele_operation_active{transport="udp"} 1\n');
  expect(calls.toSorted()).toEqual(["http", "tcp", "udp"]);
  release.resolve();
  await app.stop();
  expect(app.hasPendingWork()).toBe(false);
  expect(app.metrics).toContain('stele_operation_active{transport="udp"} 0\n');
  expect(app.metrics).toContain(
    'stele_operation_duration_seconds_count{transport="udp",outcome="cancelled"} 1\n',
  );
  checkTcpReleased(httpPort);
  checkTcpReleased(ports.tcp);
  (await Bun.udpSocket({ hostname, port: ports.udp })).close();
});

it("withdraws all listeners on UDP failure and restarts without stale callbacks", async () => {
  const { app, ports } = fixture();
  const { socket, handler } = await listen(app);
  const httpPort = app.port!;
  const error = () => handler.error!(socket, new Error("listener error"));
  error();
  expect(await app.ready()).toBe(true);
  socket.close();
  error();
  expect(await app.ready()).toBe(false);
  await vi.waitFor(() => expect(app.hasPendingWork()).toBe(false));
  checkTcpReleased(httpPort);
  checkTcpReleased(ports.tcp);
  (await Bun.udpSocket({ hostname, port: ports.udp })).close();
  await app.listen(0);
  error();
  expect(await app.ready()).toBe(true);
  await Promise.all([app.stop(), app.stop()]);
  expect(app.hasPendingWork()).toBe(false);
});
