import { expect, it, onTestFinished, vi } from "vitest";
import {
  Metrics,
  OperationError,
  OperationPolicy,
  UpgradeHandshake,
  type Peer,
  type TransportHost,
} from "stele-core";
import {
  websocket,
  type GroupDecision,
  type LocalGroups,
  type SocketOptions,
} from "stele-websocket";

class Authenticate extends UpgradeHandshake {
  async accept() {
    return {
      principal: { tenant: "north", subject: "alice" },
      expiresAtMs: Date.now() + 60_000,
    };
  }
}

class Access extends OperationPolicy<GroupDecision> {
  async allows() {
    return true;
  }
}

const options = {
  name: "socket",
  path: "/ws",
  upgrade: { handshake: Authenticate, origins: [], allowMissingOrigin: true },
  operations: [],
};

const action = (type: "join" | "leave", id: string, group = "stock") =>
  JSON.stringify({ v: 1, type, id, group });

async function setup(
  dispatch: TransportHost["dispatch"] = async () => true,
  changes: Partial<SocketOptions> = {},
  enabled = true,
) {
  let groups!: LocalGroups<unknown>;
  const definition = websocket({
    ...options,
    ...(enabled && {
      groups: {
        access: Access,
        onOpen: (active: LocalGroups<unknown>) => {
          groups = active;
        },
      },
    }),
    ...changes,
  });
  const signal = new AbortController().signal;
  const sessionMetrics = new Metrics().registerTransport("socket").sessions;
  const instance = definition.create({
    mode: "network",
    signal,
    draining: signal,
    sessionMetrics,
    dispatch,
    fatal(error) {
      throw error;
    },
  });
  await instance.open();
  const adapter = instance.upgrade!;
  onTestFinished(() => instance.close());
  function open(tenant = "north", statuses: number[] = []) {
    const received: unknown[] = [];
    const closed: number[] = [];
    const peer: Peer = {
      send(frame) {
        received.push(JSON.parse(frame));
        return statuses.shift() ?? 1;
      },
      close(code) {
        closed.push(code);
      },
      terminate() {},
    };
    adapter.open(peer, {
      principal: { tenant, subject: "alice" },
      expiresAtMs: Date.now() + 60_000,
    });
    return {
      peer,
      received,
      closed,
      send: (text: string) => adapter.message(peer, text),
    };
  }
  return { definition, groups, instance, adapter, open, sessionMetrics };
}

it("never crosses tenants or revoked memberships", async () => {
  let allowed = true;
  const pending = Promise.withResolvers<boolean>();
  const entered = Promise.withResolvers<void>();
  let block = false;
  const { groups, open } = await setup(async (_, input, meta) => {
    if (
      meta?.principal?.subject !== "alice" ||
      (input as GroupDecision).group !== "stock"
    )
      throw new OperationError("denied");
    if (block) {
      entered.resolve();
      return pending.promise;
    }
    return allowed;
  });
  const { peer, received } = open();
  const other = open("south");
  await groups.join(peer, "stock");
  await groups.join(other.peer, "stock");
  expect(await groups.publish("south", "stock", 1)).toBe(1);
  expect(other.received).toEqual([
    { v: 1, type: "event", group: "stock", data: 1 },
  ]);
  expect(received).toEqual([]);
  allowed = false;
  expect(await groups.publish("north", "stock", 2)).toBe(0);
  expect(received).toEqual([]);
  allowed = true;
  await groups.join(peer, "stock");
  block = true;
  const publishing = groups.publish("north", "stock", 3);
  await entered.promise;
  groups.leave(peer, "stock");
  block = false;
  await groups.join(peer, "stock");
  pending.resolve(true);
  expect(await publishing).toBe(0);
  expect(received).toEqual([]);
});

it("reserves group capacity before awaiting a decision and cancels a pending join on leave", async () => {
  const started = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<boolean>();
  const { groups, open } = await setup(
    async (_, input) => {
      if ((input as GroupDecision).group !== "stock") return true;
      started.resolve();
      return pending.promise;
    },
    { maxGroupsPerSession: 1, maxCallsPerSession: 1 },
  );
  const { peer, received, send, closed } = open();
  send(action("join", "j"));
  try {
    await started.promise;
    expect(closed).toEqual([]);
    expect(received).toEqual([]);
    await expect(groups.join(peer, "other")).rejects.toMatchObject({
      code: "overloaded",
    });
    send(action("leave", "l"));
    await vi.waitFor(() =>
      expect(received).toContainEqual({
        v: 1,
        type: "result",
        id: "l",
        ok: true,
        value: null,
      }),
    );
    await groups.join(peer, "other");
  } finally {
    pending.resolve(true);
  }
  await vi.waitFor(() =>
    expect(received).toContainEqual({
      v: 1,
      type: "result",
      id: "j",
      ok: false,
      code: "cancelled",
    }),
  );
  expect(await groups.publish("north", "stock", 1)).toBe(0);
  expect(await groups.publish("north", "other", 2)).toBe(1);
});

it("disables groups without a protected policy and hides the decision from ordinary calls", async () => {
  expect(() =>
    websocket({ ...options, groups: { access: "public" as never } }),
  ).toThrow();
  const disabled = await setup(undefined, {}, false);
  const guest = disabled.open();
  guest.send(action("join", "g"));
  await vi.waitFor(() =>
    expect(guest.received).toEqual([
      { v: 1, type: "result", id: "g", ok: false, code: "denied" },
    ]),
  );
  const { definition, open } = await setup();
  const { send, received } = open();
  send(
    JSON.stringify({
      v: 1,
      type: "call",
      id: "o",
      operation: definition.operations[0]!.name,
      input: { group: "stock", action: "receive" },
    }),
  );
  await vi.waitFor(() =>
    expect(received).toEqual([
      { v: 1, type: "result", id: "o", ok: false, code: "denied" },
    ]),
  );
});

it("rejects malformed or forged group frames and enforces the group limit in bytes", async () => {
  const { open } = await setup();
  const exact = open();
  exact.send(action("join", "a", "é".repeat(64)));
  await vi.waitFor(() => expect(exact.received).toHaveLength(1));
  for (const change of [
    { group: "" },
    { group: "€".repeat(43) },
    { id: 1 },
    { v: 2 },
    { type: "event" },
    { tenant: "south" },
    { commandId: "cmd" },
    { data: null },
  ]) {
    const { send, closed } = open();
    send(
      JSON.stringify({
        v: 1,
        type: "join",
        id: "a",
        group: "stock",
        ...change,
      }),
    );
    expect(closed).toEqual([1007]);
  }
});

it("rejects non-boolean grants, releases failed joins and bounds serialized events", async () => {
  let decision: unknown = "yes";
  const { groups, open } = await setup(async () => decision, {
    maxGroupsPerSession: 1,
    maxResponseBytes: 96,
  });
  const { peer, received } = open();
  await expect(groups.join(peer, "forbidden")).rejects.toMatchObject({
    code: "denied",
  });
  decision = true;
  await groups.join(peer, "stock");
  await expect(
    groups.publish("north", "stock", "é".repeat(50)),
  ).rejects.toThrow();
  await expect(groups.publish("north", "stock", undefined)).rejects.toThrow();
  expect(received).toEqual([]);
});

it("forgets closed and replaced peers and never shares groups between runs", async () => {
  const a = await setup();
  const b = await setup();
  const { peer, received } = a.open();
  await a.groups.join(peer, "stock");
  expect(await b.groups.publish("north", "stock", 1)).toBe(0);
  a.adapter.open(peer, await new Authenticate().accept());
  expect(await a.groups.publish("north", "stock", 2)).toBe(0);
  await a.groups.join(peer, "stock");
  a.adapter.close(peer, 1000);
  await expect(a.groups.join(peer, "stock")).rejects.toThrow();
  expect(await a.groups.publish("north", "stock", 3)).toBe(0);
  const c = a.open();
  await a.groups.join(c.peer, "stock");
  a.instance.withdraw();
  expect(await a.groups.publish("north", "stock", 4)).toBe(0);
  expect(received).toEqual([]);
  expect(c.received).toEqual([]);
});

it.each(["immediate", "drain"])(
  "distinguishes failed decisions from refused deliveries at %s send",
  async (phase) => {
    let failure: Error | undefined;
    const { groups, adapter, open, sessionMetrics } = await setup(async () => {
      if (failure) throw failure;
      return true;
    });
    const { peer, received } = open("north", phase === "drain" ? [-1] : []);
    await groups.join(peer, "stock");
    if (phase === "drain") {
      await groups.publish("north", "stock", "first");
      await groups.publish("north", "stock", "blocked");
      expect(sessionMetrics.queuedMessages).toBe(1);
      received.length = 0;
    }
    failure = new OperationError("internal");
    if (phase === "drain") {
      adapter.drain(peer);
      await vi.waitFor(() => expect(sessionMetrics.queuedMessages).toBe(0));
    } else {
      expect(await groups.publish("north", "stock", "blocked")).toBe(0);
    }
    expect(sessionMetrics).toMatchObject({ errors: 1, rejected: 0 });
    failure = new Error("unexpected decision failure");
    expect(await groups.publish("north", "stock", "blocked")).toBe(0);
    expect(sessionMetrics).toMatchObject({ errors: 2, rejected: 0 });
    failure = new OperationError("denied");
    expect(await groups.publish("north", "stock", "blocked")).toBe(0);
    expect(sessionMetrics).toMatchObject({ errors: 2, rejected: 1 });
    expect(received).toEqual([]);
  },
);

it.each(["revoked", "left", "replaced"])(
  "rechecks a queued event at drain when membership is %s",
  async (reason) => {
    let allowed = true;
    const { groups, adapter, open } = await setup(async () => allowed);
    const { peer, received, send } = open("north", [-1]);
    await groups.join(peer, "stock");
    expect(await groups.publish("north", "stock", "first")).toBe(1);
    expect(await groups.publish("north", "stock", "stale")).toBe(1);
    if (reason === "revoked") allowed = false;
    else if (reason === "left") {
      groups.leave(peer, "stock");
      await groups.join(peer, "stock");
    } else adapter.open(peer, await new Authenticate().accept());
    send(action("leave", "barrier", "other"));
    adapter.drain(peer);
    await vi.waitFor(() =>
      expect(received).toContainEqual({
        v: 1,
        type: "result",
        id: "barrier",
        ok: true,
        value: null,
      }),
    );
    expect(received).toHaveLength(2);
    expect(received[0]).toEqual({
      v: 1,
      type: "event",
      group: "stock",
      data: "first",
    });
  },
);

it("retains a reply's correlation ID until it reaches the native socket", async () => {
  const { groups, open } = await setup();
  const { peer, received, closed, send } = open("north", [-1]);
  await groups.join(peer, "stock");
  await groups.publish("north", "stock", 1);
  send(action("leave", "busy"));
  send(action("join", "busy"));
  expect(closed).toEqual([1008]);
  expect(received).toHaveLength(1);
});

it("applies a leave during a suspended drain even after another join", async () => {
  const started = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<boolean>();
  let blocked = false;
  const { groups, adapter, open } = await setup(async (_, input) => {
    if ((input as GroupDecision).action === "receive" && blocked) {
      started.resolve();
      return pending.promise;
    }
    return true;
  });
  const { peer, received, send } = open("north", [-1]);
  await groups.join(peer, "stock");
  await groups.publish("north", "stock", 1);
  await groups.publish("north", "stock", 2);
  blocked = true;
  adapter.drain(peer);
  try {
    await started.promise;
    send(action("leave", "l"));
    await groups.join(peer, "stock");
  } finally {
    pending.resolve(true);
  }
  await vi.waitFor(() =>
    expect(received).toEqual([
      { v: 1, type: "event", group: "stock", data: 1 },
      { v: 1, type: "result", id: "l", ok: true, value: null },
    ]),
  );
});

it("waits for the run's publisher registration before opening the adapter", async () => {
  const ready = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const signal = new AbortController().signal;
  const instance = websocket({
    ...options,
    groups: {
      access: Access,
      async onOpen() {
        started.resolve();
        await ready.promise;
      },
    },
  }).create({
    mode: "memory",
    signal,
    draining: signal,
    dispatch: async () => true,
    fatal(error) {
      throw error;
    },
  });
  onTestFinished(() => instance.close());
  const opening = instance.open();
  await started.promise;
  const status = await Promise.race([
    opening.then(() => "early"),
    Promise.resolve().then(() => "waiting"),
  ]);
  ready.resolve();
  await opening;
  expect(status).toBe("waiting");
});

it("tracks a drain blocked in a permission check through withdrawal", async () => {
  const started = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<boolean>();
  let block = false;
  const { groups, instance, adapter, open, sessionMetrics } = await setup(
    async () => {
      if (!block) return true;
      started.resolve();
      return pending.promise;
    },
  );
  const { peer, received } = open("north", [-1]);
  await groups.join(peer, "stock");
  await groups.publish("north", "stock", 1);
  await groups.publish("north", "stock", 2);
  block = true;
  adapter.drain(peer);
  try {
    await started.promise;
    expect(sessionMetrics.queuedMessages).toBe(1);
    expect(sessionMetrics.queuedBytes).toBeGreaterThan(0);
    instance.withdraw();
    expect(sessionMetrics.activeSessions).toBe(0);
    expect(sessionMetrics.queuedMessages).toBe(0);
    expect(sessionMetrics.queuedBytes).toBe(0);
    expect(instance.hasPendingWork()).toBe(true);
  } finally {
    pending.resolve(true);
  }
  await instance.close();
  expect(instance.hasPendingWork()).toBe(false);
  expect(received).toEqual([{ v: 1, type: "event", group: "stock", data: 1 }]);
});

it.each(["join", "receive"])(
  "waits for a suspended %s decision before closing",
  async (action) => {
    const started = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<boolean>();
    const { groups, instance, open } = await setup(async (_, input) => {
      if ((input as GroupDecision).action !== action) return true;
      started.resolve();
      return pending.promise;
    });
    const { peer, received } = open();
    if (action === "receive") await groups.join(peer, "stock");
    const delivery =
      action === "join"
        ? expect(groups.join(peer, "stock")).rejects.toMatchObject({
            code: "cancelled",
          })
        : expect(groups.publish("north", "stock", 1)).resolves.toBe(0);
    try {
      await started.promise;
      instance.withdraw();
      expect(instance.hasPendingWork()).toBe(true);
    } finally {
      pending.resolve(true);
    }
    await instance.close();
    await delivery;
    expect(instance.hasPendingWork()).toBe(false);
    expect(received).toEqual([]);
  },
);
