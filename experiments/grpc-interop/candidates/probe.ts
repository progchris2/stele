import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import {
  statuses,
  type Observation,
  type Scenario,
  type Server,
} from "../scripts/matrix.ts";

const [, , role, name, directory, port] = process.argv;
export const scenario = name as Scenario;
export const address = `127.0.0.1:${port ?? "0"}`;
const tls = ["tls", "unknown-ca", "wrong-name"].includes(scenario);
const pem = (file: string) => readFileSync(join(directory, file));
export const root =
  tls && role === "client"
    ? pem(scenario === "unknown-ca" ? "unknown.pem" : "ca.pem")
    : undefined;
export const identity =
  tls && role === "server"
    ? {
        key: pem("key.pem"),
        cert: pem(scenario === "wrong-name" ? "wrong.pem" : "server.pem"),
      }
    : undefined;
export const deadlineMs = scenario === "deadline" ? 750 : 5000;
export const maxSend =
  scenario === "oversize" && role === "client" ? 131072 : 65536;
const revision = 9_007_199_254_740_993n;
const query = { sku: "A" };
type Query = typeof query;
type Line = Query & { quantity: number };
export type Level = Query & { available: number; revision: bigint };
type Receipt = { confirmed: boolean; reservationId?: string };
export type Client = {
  reserve: (input: Line, token: string) => Promise<Receipt>;
  watch: (
    input: Query,
    token: string,
    signal: AbortSignal,
  ) => AsyncIterable<Level>;
  count: (input: Line[], token: string) => Promise<{ total: bigint }>;
  check: (input: AsyncIterable<Query>, token: string) => AsyncIterable<Level>;
  code: (error: unknown) => number;
  close: () => void;
};

export const stats: Server & { decoded: number } = {
  calls: 0,
  authHeaders: 0,
  mutations: 0,
  cancelled: 0,
  valid: true,
  decoded: 0,
};
const sold = Promise.withResolvers<void>();
const cancelled = Promise.withResolvers<void>();

export function open(token: string | null) {
  stats.calls++;
  if (!["Bearer test-a", "Bearer test-b"].includes(token ?? "")) {
    stats.valid = false;
    throw new Error("unexpected credential");
  }
}

async function blocked(signal: AbortSignal) {
  if (!signal.aborted)
    await new Promise<void>((resolve) =>
      signal.addEventListener("abort", () => resolve(), { once: true }),
    );
  stats.cancelled++;
  cancelled.resolve();
}

function validate(request: Query, quantity = 1) {
  if (request.sku !== "A" || quantity < 1) {
    stats.valid = false;
    throw new Error("unexpected input");
  }
}

export const service = {
  async reserve(input: Line, signal: AbortSignal): Promise<Receipt> {
    validate(input, input.quantity);
    if (stats.mutations || input.quantity > 1) return { confirmed: false };
    stats.mutations++;
    sold.resolve();
    if (scenario === "loss") {
      console.log("cut");
      await blocked(signal);
    }
    return { confirmed: true, reservationId: "r1" };
  },
  async *watch(input: Query, signal: AbortSignal): AsyncGenerator<Level> {
    validate(input);
    if (scenario === "slow") {
      for (let i = 0; i < 128; i++)
        yield {
          sku: "A".repeat(32768),
          available: 1,
          revision: revision + BigInt(i),
        };
      return;
    }
    yield { sku: "A", available: 1, revision };
    if (scenario === "partial" || scenario === "cancel-server") return;
    if (scenario === "watch") {
      await sold.promise;
      yield { sku: "A", available: 0, revision: revision + 1n };
    }
    await blocked(signal);
  },
  async count(input: AsyncIterable<Line>) {
    let total = 0n;
    for await (const line of input) {
      validate(line, line.quantity);
      total += BigInt(line.quantity);
    }
    if (scenario === "watch" || scenario === "deadline")
      await cancelled.promise;
    return { total };
  },
  async *check(input: AsyncIterable<Query>) {
    let received = 0;
    for await (const item of input) {
      validate(item);
      if (++received === 1) yield { sku: "A", available: 1, revision };
    }
    if (received !== 2) throw new Error("expected two queries");
    yield { sku: "A", available: 1, revision };
  },
};

export const result: Observation = {
  messages: 0,
  valid: true,
  initial: false,
  trailers: false,
  status: "OK",
};
function check(valid: boolean) {
  result.valid &&= valid;
}
function message(valid: boolean) {
  result.messages++;
  check(valid);
}
function level(item: Level, sold = false) {
  message(
    item.sku === "A" &&
      item.available === Number(!sold) &&
      item.revision === revision + BigInt(sold),
  );
}
const token = "Bearer test-a";

async function probe(client: Client) {
  const reserve = (quantity = 1, credential = token, sku = "A") =>
    client.reserve({ sku, quantity }, credential);
  if (scenario === "count") {
    message((await client.count([], token)).total === 0n);
    message(
      (
        await client.count(
          [
            { sku: "A", quantity: 2 },
            { sku: "A", quantity: 3 },
          ],
          token,
        )
      ).total === 5n,
    );
  } else if (scenario === "duplex") {
    const first = Promise.withResolvers<void>();
    let halfClosed = false;
    async function* requests() {
      yield query;
      await first.promise;
      yield query;
      halfClosed = true;
    }
    for await (const item of client.check(requests(), token)) {
      level(item);
      if (result.messages === 1) first.resolve();
      else check(halfClosed);
    }
  } else if (
    ["watch", "deadline", "partial", "cancel-server", "slow"].includes(scenario)
  ) {
    const controller = new AbortController();
    for await (const item of client.watch(query, token, controller.signal)) {
      const i = result.messages;
      if (scenario === "slow") {
        message(
          item.sku === "A".repeat(32768) &&
            item.revision === revision + BigInt(i) &&
            item.available === 1,
        );
        if (!i) check(!(await reserve(2)).confirmed);
        await setImmediate();
      } else {
        level(item, i === 1);
        if (scenario === "watch") {
          if (!i) {
            const [a, b] = await Promise.all([
              reserve(),
              reserve(1, "Bearer test-b"),
            ]);
            check(a.confirmed !== b.confirmed);
          } else controller.abort();
        }
      }
    }
  } else {
    if (scenario === "oversize") check(!(await reserve(2)).confirmed);
    const receipt = await reserve(
      1,
      token,
      scenario === "oversize" ? "A".repeat(65537) : "A",
    );
    message(receipt.confirmed && receipt.reservationId === "r1");
  }
}

export async function run(
  create: () => Client,
  listen: () => Promise<{ port: number; stop: () => Promise<void> }>,
) {
  if (role === "client") {
    const client = create();
    try {
      try {
        await probe(client);
      } catch (error) {
        const code = client.code(error);
        if (!statuses[code] || !code) throw error;
        result.status = statuses[code];
        if (
          /unable to verify|issuer|self.signed|unknown ca|untrusted|certificate verify failed/i.test(
            String(error),
          )
        )
          result.tlsFailure = "unknown-ca";
        if (/hostname|altnames|peer name|alternate names/i.test(String(error)))
          result.tlsFailure = "wrong-name";
      }
      // Snapshot the original stream before the same-channel witness RPC can
      // update any of its metadata observers. Closing the channel comes last.
      const evidence = { ...result };
      if (scenario === "watch" || scenario === "deadline") {
        try {
          evidence.acknowledged = (await client.count([], token)).total === 0n;
        } catch {
          evidence.acknowledged = false;
        }
      }
      console.log(JSON.stringify(evidence));
    } finally {
      client.close();
    }
    return;
  }
  if (role !== "server") throw new Error("unknown role");
  const server = await listen();
  const stopped = new Promise<void>((resolve) =>
    process.once("SIGTERM", () => resolve()),
  );
  console.log(server.port);
  await stopped;
  if (scenario === "loss" && stats.calls) {
    const timer = setTimeout(() => {
      stats.valid = false;
      cancelled.resolve();
    }, 2000);
    await cancelled.promise;
    clearTimeout(timer);
  }
  const snapshot = JSON.stringify(stats);
  await server.stop();
  console.log(snapshot);
}
