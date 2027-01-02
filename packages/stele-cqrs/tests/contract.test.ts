import { expect, it } from "vitest";
import {
  Application,
  InMemoryLoggerAdapter,
  OperationHandler,
  Service,
  type TransportDefinition,
  type TransportHost,
} from "stele-core";
import { command, query, type Message } from "stele-cqrs";
import { bindingOf, outputParserOf } from "../src/contract";

class Echo extends OperationHandler<string, string> {
  async handle(input: string) {
    return input;
  }
}
class Other extends Echo {}

const spec = {
  name: "stock.reserve",
  parseInput: (raw: unknown) => String(raw),
  parseOutput: (raw: unknown) => String(raw),
  handler: Echo,
  access: "public" as const,
};

function local(messages: readonly Message[]) {
  let starts = 0;
  let active: TransportHost | undefined;
  class Probe extends Service {
    override async start() {
      starts++;
    }
  }
  class App extends Application {
    override readonly services = [Probe];
  }
  const transport: TransportDefinition = {
    name: "cqrs",
    manifest: { name: "test", version: "1.0.0", coreRange: "*" },
    endpoint: { kind: "local" },
    operations: messages.map((message) => bindingOf(message)),
    create(host) {
      return {
        async open() {
          active = host;
        },
        withdraw() {
          active = undefined;
        },
        async close() {},
        hasPendingWork: () => false,
      };
    },
  };
  return {
    app: new App({
      logger: new InMemoryLoggerAdapter(),
      transports: [transport],
    }),
    get starts() {
      return starts;
    },
    dispatch(name: string, input: unknown) {
      if (!active) throw new Error("Inactive transport");
      return active.dispatch(name, input);
    },
  };
}

it("rejects ambiguous handlers before startup", async () => {
  const reserve = command(spec);
  for (const duplicate of [
    reserve,
    command({ ...spec, handler: Other }),
    query(spec),
  ]) {
    for (const run of ["inspect", "start", "listen"] as const) {
      const fixture = local([reserve, duplicate]);
      const { app } = fixture;
      try {
        await expect(
          run === "listen" ? app.listen(0) : app[run](),
        ).rejects.toThrow(/Duplicate operation/);
        expect(fixture.starts).toBe(0);
        expect(app.port).toBeUndefined();
      } finally {
        await app.stop();
      }
    }
  }
});

it("rejects missing handlers and implicit access", () => {
  expect(() => command({ ...spec, handler: undefined! })).toThrow(/handler/i);
  expect(() => query({ ...spec, access: undefined! })).toThrow(/access/i);
});

it("requires a stable name and both parsers", () => {
  for (const name of ["", " ", " stock", "stock ", undefined!])
    expect(() => command({ ...spec, name })).toThrow(/name/i);
  expect(() =>
    command<string, string>({ ...spec, parseInput: undefined! }),
  ).toThrow(/parseInput/);
  expect(() => query({ ...spec, parseOutput: undefined! })).toThrow(
    /parseOutput/,
  );
});

it("keeps a single binding and decoder private to the original descriptor", () => {
  const reserve = command(spec);
  const read = query({ ...spec, name: "stock.read" });
  expect(reserve).toStrictEqual({ kind: "command", name: "stock.reserve" });
  expect(read).toStrictEqual({ kind: "query", name: "stock.read" });
  for (const message of [reserve, read]) {
    expect(Object.isFrozen(message)).toBe(true);
    expect(bindingOf(message)).toBe(bindingOf(message));
    expect(() => bindingOf({ ...message })).toThrow(TypeError);
    expect(() => outputParserOf({ ...message })).toThrow(TypeError);
  }
});

it("shares a handler across names and snapshots the original parsers", async () => {
  const mutable = { ...spec };
  const reserve = command(mutable);
  const read = query({ ...spec, name: "stock.read" });
  mutable.name = "renamed";
  mutable.parseInput = mutable.parseOutput = () => "changed";
  const fixture = local([reserve, read]);
  await fixture.app.start();
  try {
    expect(fixture.starts).toBe(1);
    expect(await fixture.dispatch("stock.reserve", 7)).toBe("7");
    expect(await fixture.dispatch("stock.read", 8)).toBe("8");
    expect(outputParserOf(reserve)(9)).toBe("9");
  } finally {
    await fixture.app.stop();
  }
});

it("rejects asynchronous parser results even from untyped callers", async () => {
  const asyncParser = (async () =>
    "value") as unknown as typeof spec.parseInput;
  const message = query({
    ...spec,
    parseInput: asyncParser,
    parseOutput: asyncParser,
  });
  const fixture = local([message]);
  await fixture.app.start();
  try {
    await expect(fixture.dispatch(message.name, 1)).rejects.toMatchObject({
      code: "invalid",
    });
    expect(() => outputParserOf(message)(2)).toThrow(TypeError);
  } finally {
    await fixture.app.stop();
  }
});
