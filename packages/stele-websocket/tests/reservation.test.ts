import { expect, it, onTestFinished } from "vitest";
import { connect } from "stele-websocket/client";
import {
  parseAvailability,
  reserve,
  type Availability,
} from "stele-websocket/examples/contract";
import { reservationDemo } from "stele-websocket/examples/reservation";

async function demo() {
  // Core snapshots exact origins before binding, including the loopback port.
  const probe = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(),
  });
  const port = probe.port!;
  await probe.stop(true);
  const instance = reservationDemo(port);
  const { app, origin } = instance;
  await app.listen(port);
  onTestFinished(() => app.stop());
  const post = (path: string, input: unknown, cookie = "", from = origin) =>
    fetch(origin + path, {
      method: "POST",
      headers: { origin: from, cookie, "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  const socket = async (cookie: string, from = origin) => {
    const url = new URL("/ws", origin);
    url.protocol = "ws:";
    const client = await connect(url, {
      createSocket(url) {
        const BunSocket = WebSocket as unknown as new (
          url: URL,
          options: { headers: Record<string, string> },
        ) => WebSocket;
        return new BunSocket(url, {
          headers: { Cookie: cookie, Origin: from },
        });
      },
    });
    onTestFinished(() => client.close());
    return client;
  };
  const login = async (user: string) => {
    const response = await post("/session", { user });
    expect(response.status).toBe(204);
    const setCookie = response.headers.get("set-cookie")!;
    expect(setCookie).toMatch(/; HttpOnly/i);
    expect(setCookie).toMatch(/; SameSite=Strict/i);
    const cookie = setCookie.split(";")[0]!;
    return {
      cookie,
      client: await socket(cookie),
      http: (sku: string) => post("/reservations", { sku }, cookie),
    };
  };
  return { ...instance, login, post, socket };
}

it("matches HTTP authorization and reservation results", async () => {
  const left = await demo();
  const right = await demo();
  const { http } = await left.login("alice");
  const { client } = await right.login("alice");
  const httpResult = reserve.parseOutput(await (await http("A")).json());
  const wsResult = await client.call(
    reserve,
    { sku: "A" },
    { commandId: "order-1" },
  );
  expect(wsResult).toEqual(httpResult);
  expect(httpResult).toEqual({ sku: "A", confirmed: true, remaining: 0 });
  for (const sku of ["B", "A"]) {
    if (sku === "A") {
      left.revoke("alice");
      right.revoke("alice");
    }
    const error = await http(sku);
    expect(error.status).toBe(403);
    expect(await error.json()).toMatchObject({ code: "denied" });
    await expect(
      client.call(reserve, { sku }, { commandId: `denied-${sku}` }),
    ).rejects.toMatchObject({
      code: "denied",
    });
  }
});

it("reserves the last unit once across concurrent HTTP and WebSocket requests", async () => {
  const { login } = await demo();
  const { http } = await login("alice");
  const { client } = await login("bob");
  const results = await Promise.all([
    http("A").then(async (response) =>
      reserve.parseOutput(await response.json()),
    ),
    client.call(reserve, { sku: "A" }, { commandId: "cmd-2" }),
  ]);
  const confirmed = results.filter((result) => result.confirmed);
  expect(confirmed).toHaveLength(1);
  expect(results.every((result) => result.remaining === 0)).toBe(true);
});

it.each(["revoke", "move"] as const)(
  "isolates availability and rechecks access after %s",
  async (change) => {
    const shop = await demo();
    const alice = await shop.login("alice");
    const bob = await shop.login("bob");
    const carol = await shop.login("carol");
    const notices: Availability[][] = [[], [], []];
    for (const [index, { client }] of [alice, bob, carol].entries()) {
      await client.subscribe("availability", parseAvailability, (value) =>
        notices[index]!.push(value),
      );
    }
    if (change === "revoke") shop.revoke("alice");
    else shop.move("alice", "south");
    expect((await alice.http("A")).status).toBe(403);
    await expect(
      alice.client.call(reserve, { sku: "A" }),
    ).rejects.toMatchObject({ code: "denied" });
    expect((await bob.http("A")).status).toBe(200);
    expect(await carol.client.call(reserve, { sku: "A" })).toEqual({
      sku: "A",
      confirmed: true,
      remaining: 0,
    });
    // Each response is a wire barrier after the broadcasts.
    for (const { client } of [alice, bob, carol])
      await expect(client.call(reserve, { sku: "B" })).rejects.toMatchObject({
        code: "denied",
      });
    expect(notices).toEqual([
      [],
      [{ sku: "A", remaining: 0 }],
      [{ sku: "A", remaining: 0 }],
    ]);
    await expect(shop.socket(alice.cookie)).rejects.toThrow();
  },
);

it("requires a same-origin session and rejects client-supplied identity", async () => {
  const { login, post, socket, origin } = await demo();
  expect((await fetch(origin)).status).toBe(200);
  const thirdParty = "http://example.test";
  expect(
    (await post("/session", { user: "alice" }, "", thirdParty)).status,
  ).toBe(403);
  expect(
    (await post("/session", { user: "alice", tenant: "south" })).status,
  ).toBe(400);
  expect((await post("/session", { user: "__proto__" })).status).toBe(400);
  expect((await post("/reservations", { sku: "A" })).status).toBe(401);
  const { cookie, client } = await login("alice");
  await expect(socket("")).rejects.toThrow();
  await expect(socket(cookie, thirdParty)).rejects.toThrow();
  expect(
    (await post("/reservations", { sku: "A" }, cookie, thirdParty)).status,
  ).toBe(403);
  const malicious = {
    sku: "A",
    principal: { subject: "carol", tenant: "south" },
  };
  expect((await post("/reservations", malicious, cookie)).status).toBe(400);
  await expect(
    client.call({ ...reserve, parseInput: (raw) => raw }, malicious),
  ).rejects.toMatchObject({ code: "invalid" });
  await expect(
    client.subscribe("private", parseAvailability, () => {}),
  ).rejects.toMatchObject({ code: "denied" });
  expect(await client.call(reserve, { sku: "A" })).toMatchObject({
    confirmed: true,
  });
});

it("rejects malformed business inputs, results and notifications", () => {
  for (const invalid of [null, {}, { sku: "" }, { sku: "A", tenant: "north" }])
    expect(() => reserve.parseInput(invalid)).toThrow();
  for (const invalid of [
    { sku: 1, remaining: 1 },
    { sku: "A", remaining: -1 },
    { sku: "A", remaining: 0.5 },
    { sku: "A", remaining: Infinity },
    { sku: "A", remaining: 0, extra: true },
  ]) {
    expect(() => parseAvailability(invalid)).toThrow();
    expect(() =>
      reserve.parseOutput({ ...invalid, confirmed: true }),
    ).toThrow();
  }
  expect(() =>
    reserve.parseOutput({ sku: "A", remaining: 0, confirmed: "no" }),
  ).toThrow();
});
