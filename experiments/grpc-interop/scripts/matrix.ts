export const statuses = [
  "OK",
  "CANCELLED",
  "UNKNOWN",
  "INVALID_ARGUMENT",
  "DEADLINE_EXCEEDED",
  "NOT_FOUND",
  "ALREADY_EXISTS",
  "PERMISSION_DENIED",
  "RESOURCE_EXHAUSTED",
  "FAILED_PRECONDITION",
  "ABORTED",
  "OUT_OF_RANGE",
  "UNIMPLEMENTED",
  "INTERNAL",
  "UNAVAILABLE",
  "DATA_LOSS",
  "UNAUTHENTICATED",
];
export const engines = ["grpc-js", "connect-node"] as const;
export type Engine = (typeof engines)[number] | "stele";
export const selectedEngine: Engine = "connect-node";
export const duplexMessages = 64;

// Expected terminal status, client messages, server calls, committed mutations,
// server-side cancellation acknowledgements. Each row uses fresh processes.
const scenarios = {
  reserve: ["Reserve", "OK", 1, 1, 1, 0],
  watch: ["WatchStock", "CANCELLED", 2, 4, 1, 1],
  count: ["CountStock", "OK", 2, 2, 0, 0],
  duplex: ["CheckStock", "OK", 2, 1, 0, 0],
  partial: ["WatchStock", "PERMISSION_DENIED", 1, 1, 0, 0],
  "cancel-server": ["WatchStock", "CANCELLED", 1, 1, 0, 0],
  expired: ["Reserve", "DEADLINE_EXCEEDED", 0, 0, 0, 0],
  deadline: ["WatchStock", "DEADLINE_EXCEEDED", 1, 2, 0, 1],
  slow: ["WatchStock", "OK", 128, 2, 0, 0],
  loss: ["Reserve", "UNAVAILABLE", 0, 1, 1, 1],
  oversize: ["Reserve", "RESOURCE_EXHAUSTED", 0, 1, 0, 0],
  tls: ["Reserve", "OK", 1, 1, 1, 0],
  "unknown-ca": ["Reserve", "UNAVAILABLE", 0, 0, 0, 0],
  "wrong-name": ["Reserve", "UNAVAILABLE", 0, 0, 0, 0],
} as const;
export type Scenario = keyof typeof scenarios;
export type Observation = {
  status: string;
  tlsFailure?: "unknown-ca" | "wrong-name";
  messages: number;
  acknowledged?: boolean;
  tenantDenied?: boolean;
  indeterminate?: boolean;
  initial: boolean;
  trailers: boolean;
  valid: boolean;
};
export type Server = {
  calls: number;
  authHeaders: number;
  mutations: number;
  cancelled: number;
  valid: boolean;
  decoded?: number;
  restarted?: boolean;
};

// No remote gRPC status exists for a failed handshake or severed TCP session.
// Keep each transport's actual local error. Never remap a trailer.
function terminal(
  scenario: Scenario,
  engine: Engine,
  direction: "client" | "server",
) {
  if (engine === "connect-node" && direction === "client") {
    if (scenario === "loss") return "CANCELLED|UNAVAILABLE";
    if (scenario === "wrong-name" || scenario === "unknown-ca")
      return "INTERNAL";
  }
  return scenarios[scenario][1];
}

export function evaluate(
  scenario: Scenario,
  client?: Observation,
  server?: Server,
  engine: Engine = "grpc-js",
  direction: "client" | "server" = "client",
) {
  if (
    !client ||
    !Number.isSafeInteger(client.messages) ||
    client.messages < 0 ||
    (client.tlsFailure !== undefined &&
      !["unknown-ca", "wrong-name"].includes(client.tlsFailure)) ||
    (client.acknowledged !== undefined &&
      typeof client.acknowledged !== "boolean") ||
    ![client.initial, client.trailers, client.valid].every(
      (v) => typeof v === "boolean",
    ) ||
    !statuses.includes(client.status)
  )
    throw new Error("malformed or missing client");
  if (
    !server ||
    typeof server.valid !== "boolean" ||
    ![
      server.calls,
      server.cancelled,
      server.mutations,
      server.authHeaders,
    ].every((n) => Number.isSafeInteger(n) && n >= 0)
  )
    throw new Error("malformed or missing server");
  const [, , baseline, calls, mutations, cancelled] = scenarios[scenario];
  const messages =
    engine === "stele" && scenario === "duplex" ? duplexMessages : baseline;
  const expected = terminal(scenario, engine, direction);
  if (!expected.split("|").includes(client.status)) return "status";
  if (
    engine === "stele" &&
    direction === "client" &&
    scenario === "loss" &&
    client.indeterminate !== true
  )
    return "uncertainty";
  if (scenario === "loss" && (client.initial || client.trailers))
    return "metadata";
  if (scenario === "loss" && engine === "stele") {
    if (server.authHeaders !== 1) return "metadata";
    if (server.decoded !== 1) return "decoder";
  }
  if (!client.valid || client.messages !== messages) return "payload";
  if (!server.valid || server.calls !== calls || server.mutations !== mutations)
    return "execution";
  if (
    server.cancelled !== cancelled ||
    ((scenario === "watch" || scenario === "deadline") && !client.acknowledged)
  )
    return "cancellation";
  if (scenario === "tls" && server.authHeaders !== 1) return "tls";
  if (engine === "stele" && (scenario === "count" || scenario === "duplex")) {
    if (server.authHeaders !== calls || !client.initial || !client.trailers)
      return "metadata";
  }
  if (scenario === "watch" && engine === "stele") {
    if (server.authHeaders !== 5) return "metadata";
    if (
      client.tenantDenied !== true ||
      (direction === "server" && server.restarted !== true)
    )
      return "execution";
  }
  if (
    (scenario === "unknown-ca" || scenario === "wrong-name") &&
    (client.tlsFailure !== scenario ||
      server.authHeaders !== 0 ||
      server.decoded !== 0 ||
      client.initial ||
      client.trailers)
  )
    return "tls";
  if (scenario === "oversize") {
    // Both the calibration and oversized requests must reach the receiver.
    if (server.authHeaders !== 2) return "metadata";
    // Connect exposes shared codec options, copied by the parser and writer.
    // The other peers count just their instrumented request deserializers.
    const expectedUses =
      engine === "connect-node" && direction === "server" ? 2 : 1;
    if (server.decoded !== expectedUses) return "decoder";
  }
  if (
    ["reserve", "partial", "cancel-server", "tls"].includes(scenario) &&
    (!client.initial || !client.trailers)
  )
    return "metadata";
  return "pass";
}

export function matrix() {
  const cases = [];
  for (const engine of engines)
    for (const runtime of ["bun", "node"] as const)
      for (const direction of ["client", "server"] as const)
        for (const trial of [1, 2, 3])
          for (const scenario of Object.keys(scenarios) as Scenario[]) {
            const [mode] = scenarios[scenario];
            const expected = terminal(scenario, engine, direction);
            cases.push({
              engine,
              runtime,
              direction,
              trial,
              scenario,
              mode,
              expected,
            });
          }
  return cases;
}

export type Entry = Omit<ReturnType<typeof matrix>[number], "engine"> & {
  engine: Engine;
};

export function steleMatrix(): Entry[] {
  return matrix()
    .filter((row) => row.runtime === "bun" && row.engine === selectedEngine)
    .map((row) => ({
      ...row,
      engine: "stele",
      expected: terminal(row.scenario, "stele", row.direction),
    }));
}
export type RecordRow = Entry & {
  os: string;
  versions: Record<string, string>;
  result: ReturnType<typeof evaluate>;
  status: string;
  ms: number;
  evidence: { client: Observation; server: Server };
};
export function key(r: Entry) {
  return [
    r.engine,
    r.runtime,
    r.direction,
    r.trial,
    r.scenario,
    r.mode,
    r.expected,
  ].join("/");
}

export function validate(rows: RecordRow[], target: "lab" | "stele" = "lab") {
  const pending = new Set(
    (target === "stele" ? steleMatrix() : matrix()).map(key),
  );
  for (const row of rows) {
    if (!pending.delete(key(row))) throw new Error("duplicate or unknown case");
    if (
      row.os !== process.platform ||
      !Number.isFinite(row.ms) ||
      row.ms < 0 ||
      ![
        "bun",
        "node",
        "python",
        "grpcio",
        "protobuf",
        "ts-proto",
        "protobuf-es",
        ...engines,
      ].every((k) => /^\d+\.\d+\.\d+$/.test(row.versions[k] ?? "")) ||
      !row.evidence ||
      row.evidence.client?.status !== row.status ||
      !Number.isSafeInteger(row.trial) ||
      !Number.isSafeInteger(row.evidence.server?.decoded) ||
      (row.evidence.server.decoded ?? -1) < 0 ||
      row.result !==
        evaluate(
          row.scenario,
          row.evidence.client,
          row.evidence.server,
          row.engine,
          row.direction,
        )
    )
      throw new Error("invalid measurement");
  }
  if (pending.size) throw new Error("missing cases");
}

// Only reviewed failures of the comparison engine on Bun can be exempted.
export function assess(
  rows: RecordRow[],
  rejections: ReadonlySet<string> = new Set(),
) {
  validate(rows);
  for (const row of rows) {
    if (row.result === "pass") continue;
    const signature = [
      row.engine,
      row.direction,
      row.scenario,
      row.result,
      row.status,
    ].join("/");
    if (
      row.runtime !== "bun" ||
      row.engine === selectedEngine ||
      !rejections.has(signature)
    )
      throw new Error(`unqualified measurement: ${signature}`);
  }
  return [selectedEngine];
}
