import { expect, it, vi } from "vitest";
import type { SessionGrant } from "stele-core";
import { metadata } from "../src/metadata";
import { fixture, frame, grant, request, rpc, send, success } from "./fixture";

it("isolates principals on one channel", async () => {
  const barrier = Promise.withResolvers<void>();
  const server = fixture(
    {
      protect: true,
      async authenticate(token) {
        if (token === "first") await barrier.promise;
        return grant(token);
      },
    },
    async () => {
      barrier.resolve();
      return success;
    },
  );
  const client = await server.open();
  await Promise.all(
    ["first", "second"].map((id) =>
      send(client, 0, {
        authorization: id,
        "x-command-id": id + "-command",
        "x-correlation-id": id + "-correlation",
      }),
    ),
  );
  expect(server.calls.map((ctx) => ctx.principal?.subject)).toEqual([
    "second",
    "first",
  ]);
  for (const ctx of server.calls)
    expect(ctx).toMatchObject({
      commandId: ctx.principal!.subject + "-command",
      correlationId: ctx.principal!.subject + "-correlation",
      operation: "allocate",
    });
  expect(server.inputs).toEqual([
    { sku: "A", quantity: 1 },
    { sku: "A", quantity: 1 },
  ]);
  expect(server.app.metrics).not.toContain("first");
  await send(client, 16);
  await send(
    client,
    7,
    { authorization: "second" },
    frame(Buffer.from([10, 1, 66, 16, 1])),
  );
  expect(server.calls).toHaveLength(2);
  server.metric("rejected_total", 1);
});

it("rejects before admission", async () => {
  const attempts: string[] = [];
  const server = fixture({
    async authenticate(token) {
      attempts.push(token);
      if (token === "invalid") throw Error("secret");
      if (token === "malformed") return grant(" ");
      return grant("alice", Date.now());
    },
  });
  const client = await server.open();
  await send(client, 16);
  for (const authorization of ["invalid", "expired", "malformed"])
    await send(client, 16, { authorization });
  for (const name of [
    "x-tenant",
    "x-subject",
    "principal",
    "x-principal",
    "x-user-id",
  ])
    await send(client, 3, { authorization: "secret", [name]: "forged" });
  for (const name of ["x-command-id", "x-correlation-id", "authorization"]) {
    await send(client, 3, { authorization: "secret", [name]: "a,b" });
    if (name !== "authorization")
      await send(client, 3, {
        authorization: "secret",
        [name]: ["one", "two"],
      });
  }
  expect(attempts).toEqual(["invalid", "expired", "malformed"]);
  expect(server.calls).toEqual([]);
  server.metric("rejected_total", 14);
  // Bun's HTTP/2 client forbids emitting a second Authorization.
  expect(() =>
    metadata(["authorization", "first", "authorization", "second"], 8192, 5000),
  ).toThrow(expect.objectContaining({ code: 3 }));
});

it("never forwards a public caller's command ID or credentials", async () => {
  const server = fixture();
  await send(await server.open(), 0, {
    authorization: "secret",
    "x-command-id": "forged",
  });
  expect(server.calls[0]?.commandId).toBeUndefined();
  expect(server.calls[0]?.principal).toBeUndefined();
});

it("counts authentication against deadlines and keeps the slot until actual cleanup", async () => {
  const entered = Promise.withResolvers<AbortSignal>();
  const finish = Promise.withResolvers<SessionGrant>();
  let attempts = 0;
  const server = fixture({
    maxInFlight: 1,
    authenticate(_token, signal) {
      attempts++;
      entered.resolve(signal);
      return finish.promise;
    },
  });
  const client = await server.open();
  const auth = { authorization: "secret" };
  try {
    const held = send(client, 4, { ...auth, "grpc-timeout": "150m" });
    const signal = await entered.promise;
    await send(client, 8, auth);
    await held;
    expect(signal.aborted).toBe(true);
    await send(client, 8, auth);
    expect(attempts).toBe(1);
    expect(server.calls).toEqual([]);
  } finally {
    finish.resolve(grant());
  }
  await send(client, 0, auth);
  expect(server.calls).toHaveLength(1);
});

it("applies the earlier grant expiration or local deadline to admitted calls", async () => {
  for (const expiry of [true, false]) {
    const expires = Date.now() + (expiry ? 350 : 10_000);
    const server = fixture(
      {
        authenticate: async () => grant("alice", expires),
        timeoutMs: expiry ? 10_000 : 100,
      },
      async (_, ctx) => {
        await new Promise<void>((resolve) =>
          ctx.signal.addEventListener("abort", () => resolve()),
        );
        return success;
      },
    );
    const client = await server.open();
    await send(client, expiry ? 16 : 4, { authorization: "secret" });
    const [ctx] = server.calls;
    expect(ctx!.signal.aborted).toBe(true);
    if (expiry) expect(ctx!.deadlineMs).toBe(expires);
    else expect(ctx!.deadlineMs).toBeLessThan(expires);
    await server.app.stop();
  }
});

it("cancels a disconnected verifier without admitting or releasing it early", async () => {
  const entered = Promise.withResolvers<AbortSignal>();
  const finish = Promise.withResolvers<SessionGrant>();
  const server = fixture({
    maxInFlight: 1,
    authenticate(_token, signal) {
      entered.resolve(signal);
      return finish.promise;
    },
  });
  const client = await server.open();
  const auth = { authorization: "secret" };
  const call = rpc(client, auth);
  call.stream.end(frame(request));
  try {
    const signal = await entered.promise;
    call.stream.close(8);
    await vi.waitFor(() => expect(signal.aborted).toBe(true));
    await send(client, 8, auth);
  } finally {
    finish.resolve(grant());
  }
  await send(client, 0, auth);
  expect(server.calls).toHaveLength(1);
});

it("withdraws during authentication and waits for a noncooperative verifier", async () => {
  const entered = Promise.withResolvers<AbortSignal>();
  const finish = Promise.withResolvers<SessionGrant>();
  const server = fixture({
    authenticate(_token, signal) {
      entered.resolve(signal);
      return finish.promise;
    },
  });
  const client = await server.open();
  const held = send(client, 14, { authorization: "secret" });
  const signal = await entered.promise;
  const stop = server.app.stop();
  try {
    await held;
    expect(signal.aborted).toBe(true);
    expect(server.app.hasPendingWork()).toBe(true);
  } finally {
    finish.resolve(grant());
    await stop;
  }
  expect(server.calls).toEqual([]);
  expect(server.app.hasPendingWork()).toBe(false);
});
