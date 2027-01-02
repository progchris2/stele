import { expect, it, onTestFinished } from "vitest";
import { OperationError, type OperationErrorCode } from "stele-core";
import { grpc } from "stele-grpc";
import { channel, defaults, fixture, send } from "./fixture";

it("maps Core failures to a single sanitized gRPC status over HTTP 200", async () => {
  const errors = [
    ["invalid", 3],
    ["denied", 7],
    ["overloaded", 8],
    ["unavailable", 14],
    ["cancelled", 1],
    ["internal", 13],
  ] as const;
  const { route } = fixture();
  let port = 0;
  let failure: OperationErrorCode | undefined;
  const instance = grpc({
    ...defaults,
    routes: [route],
    onBound: (bound) => {
      port = bound;
    },
  }).create({
    mode: "network",
    signal: new AbortController().signal,
    draining: new AbortController().signal,
    accepting: () => true,
    async dispatch() {
      if (failure) throw new OperationError(failure);
      throw new Error("sensitive exception");
    },
    fatal: () => {
      throw new Error("unexpected fatal");
    },
  });
  onTestFinished(() => instance.close());
  await instance.open();
  const client = channel(port);
  for (const [code, status] of errors) {
    failure = code;
    await send(client, status);
  }
  failure = undefined;
  await send(client, 13);
});

it("refuses unknown methods, other protocols and compressed input before dispatch", async () => {
  const server = fixture();
  const client = await server.open();
  await send(client, 12, { ":path": "/test.Unknown/Read" });
  for (const contentType of [
    "application/grpc-web",
    "application/proto",
    "application/grpc+json",
  ])
    await send(client, 12, { "content-type": contentType });
  await send(client, 12, { "grpc-encoding": "gzip" });
  await send(client, 12, {}, Buffer.from([1, 0, 0, 0, 0]));
  expect(server.calls).toEqual([]);
  server.metric("rejected_total", 6);
});
