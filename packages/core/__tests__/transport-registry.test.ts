import { describe, expect, it } from "vitest";
import {
  getOperationSpec,
  operation,
  OperationHandler,
  OperationPolicy,
  type TransportDefinition,
} from "../application/transport-contract";
import { compileTransports } from "../application/transport-registry";
import { Router } from "../router/router";

class Read extends OperationHandler<string, string> {
  async handle(input: string) {
    return input;
  }
}

class Allowed extends OperationPolicy<string> {
  async allows() {
    return true;
  }
}

const spec = {
  name: "read",
  parse: (raw: unknown) => String(raw),
  handler: Read,
  access: Allowed,
};
const read = operation(spec);
const manifest = { name: "test", version: "1.0.0", coreRange: "*" };

function transport(
  name: string,
  endpoint: TransportDefinition["endpoint"] = { kind: "local" },
): TransportDefinition {
  return {
    name,
    manifest,
    endpoint,
    operations: [read],
    create() {
      throw new Error("Unexpected adapter creation");
    },
  };
}

describe("transport registry", () => {
  it("rejects invalid declarations before creation", () => {
    const first = transport("first", { kind: "listener", port: 65535 });
    const second = transport("second", { kind: "http", path: "/stock/42" });
    expect(() =>
      compileTransports([first, second], new Router()),
    ).not.toThrow();
    const invalid: TransportDefinition[] = [
      transport(""),
      transport("  "),
      transport("first"),
      { ...transport("third"), endpoint: { kind: "unknown" } as never },
      { ...transport("third"), manifest: { ...manifest, name: "" } },
      { ...transport("third"), manifest: { ...manifest, version: "" } },
      { ...transport("third"), manifest: { ...manifest, apiVersion: 999 } },
      {
        ...transport("third"),
        manifest: { ...manifest, coreRange: "<0.0.0" },
      },
      { ...transport("third"), operations: [read, operation(spec)] },
      { ...transport("third"), operations: [operation({ ...spec, name: "" })] },
      transport("third", { kind: "listener", port: 65535 }),
      transport("third", { kind: "http", path: "/stock/42" }),
      transport("third", { kind: "http", path: "/stock//42/" }),
    ];
    for (const candidate of invalid) {
      let created = 0;
      const definitions = [first, second, candidate].map((definition) => ({
        ...definition,
        create() {
          created++;
          throw new Error("Unexpected adapter creation");
        },
      }));
      const compile = () => compileTransports(definitions, new Router());
      expect(compile).toThrow();
      expect(created).toBe(0);
    }
  });

  it("requires a factory", () => {
    const def = { ...transport("test"), create: undefined! };
    expect(() => compileTransports([def], new Router())).toThrow();
  });

  it("preserves the factory receiver for private fields after compilation", () => {
    const instance = {
      async open() {},
      withdraw() {},
      async close() {},
      hasPendingWork: () => false,
    };
    class Local implements TransportDefinition {
      readonly name = "test";
      readonly manifest = manifest;
      readonly endpoint = { kind: "local" } as const;
      readonly operations = [read];
      readonly #instance = instance;
      create() {
        return this.#instance;
      }
    }
    const registry = compileTransports([new Local()], new Router());
    const created = registry.definitions[0]!.create({
      mode: "memory",
      signal: new AbortController().signal,
      draining: new AbortController().signal,
      async dispatch() {},
      fatal() {},
    });
    expect(created).toBe(instance);
  });

  it("checks the declared API version even when inherited", () => {
    class Incompatible {
      name = "test";
      version = "1.0.0";
      coreRange = "*";
      get apiVersion() {
        return 999;
      }
    }
    const def = { ...transport("test"), manifest: new Incompatible() };
    expect(() => compileTransports([def], new Router())).toThrow(/API/);
  });

  it("validates the same endpoint snapshot it retains", () => {
    let reads = 0;
    const def = transport("test", {
      kind: "listener",
      get port() {
        return ++reads === 1 ? 1234 : -1;
      },
    });
    const registry = compileTransports([def], new Router());
    expect(registry.definitions[0]?.endpoint).toEqual({
      kind: "listener",
      port: 1234,
    });
    expect(reads).toBe(1);
  });

  it("isolates operation names per transport and permits ephemeral ports", () => {
    const listener = { kind: "listener", port: 0 } as const;
    const other = operation({ ...spec, access: "public" });
    const registry = compileTransports(
      [
        transport("second", listener),
        { ...transport("first", listener), operations: [other] },
        transport("last", { kind: "listener", port: 65535 }),
      ],
      new Router(),
    );
    expect(registry.definitions.map((def) => def.name)).toEqual([
      "second",
      "first",
      "last",
    ]);
    expect(registry.operation("second", "read")).toBe(read);
    expect(registry.operation("first", "read")).toBe(other);
    expect(registry.operation("first", "absent")).toBeUndefined();
    expect(registry.operation("absent", "read")).toBeUndefined();
  });

  it.each([-1, 1.5, 65536, NaN, Infinity])("rejects port %s", (port) => {
    const def = transport("bad", { kind: "listener", port });
    expect(() => compileTransports([def], new Router())).toThrow();
  });

  it.each([
    "relative",
    "//host/path",
    "/:id",
    "/files/*rest",
    "/items?",
    "/a#b",
    "/a/../b",
    "/a/%2e%2e/b",
    "/a\\b",
  ])("rejects non-literal or ambiguous HTTP path %s", (path) => {
    const def = transport("bad", { kind: "http", path });
    expect(() => compileTransports([def], new Router())).toThrow();
  });

  it.each([
    ["GET", "/stock/:id"],
    ["HEAD", "/stock/42"],
    ["GET", "/*path"],
  ] as const)("detects %s %s without execution", (method, path) => {
    let calls = 0;
    const router = new Router();
    router.addRoute(method, path, () => {
      calls++;
      return new Response();
    });
    const def = transport("test", { kind: "http", path: "/stock/42" });
    expect(router.matches("HEAD", "/stock/42")).toBe(true);
    expect(() => compileTransports([def], router)).toThrow();
    expect(calls).toBe(0);
  });

  it("normalizes empty segments for a plain HTTP reservation", () => {
    const def = transport("test", { kind: "http", path: "/stock//42/" });
    const registry = compileTransports([def], new Router());
    expect(registry.definitions[0]?.endpoint).toEqual({
      kind: "http",
      path: "/stock/42",
    });
  });

  it("allows unrelated HTTP methods and paths", () => {
    const router = new Router();
    router.addRoute("POST", "/stock/42", () => new Response());
    router.addRoute("GET", "/other/:id", () => new Response());
    const def = transport("test", { kind: "http", path: "/stock/42" });
    expect(() => compileTransports([def], router)).not.toThrow();
  });

  it("rejects forged bindings, missing access and invalid prototype methods", () => {
    class Field extends OperationHandler<string, string> {
      handle = async (input: string) => input;
    }
    class MissingPolicy extends OperationPolicy<string> {
      allows = async () => true;
    }
    const invalid = [
      { ...read },
      operation({ ...spec, access: undefined! }),
      operation({ ...spec, parse: undefined! }),
      operation({ ...spec, handler: Field }),
      operation({ ...spec, access: MissingPolicy }),
    ];
    for (const binding of invalid) {
      const def = { ...transport("test"), operations: [binding] };
      expect(() => compileTransports([def], new Router())).toThrow();
    }
  });

  it("keeps the original parser and receiver for class declarations", () => {
    class ReadSpec {
      name = "read";
      handler = Read;
      access = Allowed;
      #prefix = "read:";
      parse(raw: unknown) {
        return this.#prefix + String(raw);
      }
    }
    const source = new ReadSpec();
    const binding = operation(source);
    source.parse = () => "changed";
    const { parse } = getOperationSpec(binding);
    expect(parse("stock")).toBe("read:stock");
  });

  it("keeps an opaque binding and snapshots declarations before validation", () => {
    const source = { ...spec };
    const binding = operation(source);
    source.name = "changed";
    source.parse = () => "changed";
    expect(Reflect.ownKeys(binding)).toEqual(["name"]);
    expect(Object.isFrozen(binding)).toBe(true);
    expect(getOperationSpec(binding).parse("original")).toBe("original");
    const endpoint = { kind: "listener" as const, port: 1234 };
    const def = {
      ...transport("test", endpoint),
      manifest: { ...manifest },
      operations: [binding],
    };
    const registry = compileTransports([def], new Router());
    def.name = "changed";
    def.manifest.name = "changed";
    def.operations.pop();
    endpoint.port = 70000;
    const saved = registry.definitions[0]!;
    expect(saved.name).toBe("test");
    expect(saved.manifest.name).toBe("test");
    expect(saved.operations).toEqual([binding]);
    expect(saved.endpoint).toEqual({ kind: "listener", port: 1234 });
    for (const value of [
      registry.definitions,
      saved,
      saved.manifest,
      saved.operations,
      saved.endpoint,
    ])
      expect(Object.isFrozen(value)).toBe(true);
  });
});
