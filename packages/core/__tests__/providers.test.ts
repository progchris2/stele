import { describe, expect, it } from "vitest";
import {
  Application,
  ConfigService,
  Controller,
  InMemoryLoggerAdapter,
  Module,
  RouteGroup,
  Service,
  ServiceOverride,
  Token,
  bind,
  factory,
  value,
  type Inject,
  type Provider,
  type Router,
} from "../index";

const settings = {
  config: new ConfigService({ REGION: "eu" }),
  logger: new InMemoryLoggerAdapter(),
};

interface Directory {
  find(): string;
}
class Lookup {
  constructor(readonly directory: Directory) {}
  run() {
    return this.directory.find();
  }
}

describe("Application providers", () => {
  it("composes plain classes before module injection and shares them across routes and services", async () => {
    const directory = new Token<Directory>("Directory");
    const prefix = new Token<string>("prefix");
    const label = new Token<string>("label");
    const events: string[] = [];
    class Store extends Service {
      override async start() {
        events.push("start");
      }
      override async stop() {
        events.push("stop");
      }
      read() {
        return "real";
      }
    }
    class Fake extends Store {
      override read() {
        return "fake";
      }
    }
    class Adapter implements Directory {
      constructor(
        readonly store: Store,
        readonly label: string,
      ) {}
      find() {
        return this.label + this.store.read();
      }
    }
    class Reader extends Service {
      static readonly inject = [Lookup] as const satisfies Inject<
        typeof Reader
      >;
      constructor(readonly lookup: Lookup) {
        super();
      }
      override async start() {
        events.push("reader");
      }
      override async stop() {
        events.push("reader:stop");
      }
    }
    const seen: Lookup[] = [];
    class Users extends Controller {
      static readonly inject = [
        Lookup,
        directory,
        Reader,
      ] as const satisfies Inject<typeof Users>;
      constructor(
        readonly lookup: Lookup,
        readonly port: Directory,
        readonly reader: Reader,
      ) {
        super();
      }
      show() {
        return {
          result: this.lookup.run(),
          shared:
            this.lookup.directory === this.port &&
            this.lookup === this.reader.lookup &&
            this.lookup === seen.at(-1),
        };
      }
    }
    class Routes extends RouteGroup {
      register(router: Router) {
        router.get("/", Users, "show");
      }
    }
    class Feature extends Module {
      static readonly inject = [Lookup] as const;
      constructor(lookup: Lookup) {
        super();
        seen.push(lookup);
      }
      override readonly groups = [Routes];
    }
    class App extends Application {
      override readonly modules = [Feature];
      override readonly providers = [
        bind(Lookup, Lookup, [directory]),
        bind(directory, Adapter, [Store, label]),
        factory(
          label,
          (cfg: ConfigService, text: string) => {
            events.push("factory");
            return cfg.getOrThrow("REGION") + text;
          },
          [ConfigService, prefix],
        ),
        value(prefix, "-"),
      ];
    }
    const app = new App({
      ...settings,
      overrides: [new ServiceOverride(Store, Fake)],
    });
    await app.inspect();
    expect(events).toEqual(["factory"]);
    for (let run = 0; run < 2; run++) {
      await app.start();
      try {
        for (let request = 0; request < 2; request++) {
          const response = await app.fetch(new Request("http://local/"));
          expect(await response.json()).toEqual({
            result: "eu-fake",
            shared: true,
          });
        }
      } finally {
        await app.stop();
      }
    }
    expect(new Set(seen).size).toBe(3);
    const cycle = ["factory", "start", "reader", "reader:stop", "stop"];
    expect(events).toEqual(["factory", ...cycle, ...cycle]);
  });

  it("keys by identity and caches falsy values, including undefined", async () => {
    const a = new Token<number>("same");
    const b = new Token<boolean>("same");
    const c = new Token<undefined>("same");
    const result = new Token<string>("result");
    let calls = 0;
    class App extends Application {
      override readonly providers = [
        value(a, 0),
        value(b, false),
        factory(c, () => {
          calls++;
          return undefined;
        }),
        factory(
          result,
          (n: number, flag: boolean, x: undefined, y: undefined) => {
            expect([n, flag, x, y]).toEqual([0, false, undefined, undefined]);
            return "ok";
          },
          [a, b, c, c],
        ),
      ];
    }
    await new App(settings).inspect();
    expect(calls).toBe(1);
  });

  it("rejects duplicate keys, missing declarations and cycles across services and providers", async () => {
    const port = new Token<Directory>("Directory");
    class Reader extends Service {
      static readonly inject = [Lookup] as const;
      constructor(readonly lookup: Lookup) {
        super();
      }
    }
    class App extends Application {
      override providers: Provider[] = [];
    }
    const app = new App(settings);
    const lookup = bind(Lookup, Lookup, [port]);
    app.providers = [lookup, lookup];
    await expect(app.inspect()).rejects.toThrow(
      "Duplicate provider for Lookup",
    );
    app.providers = [lookup];
    await expect(app.start()).rejects.toThrow("Directory");
    app.providers = [
      factory(port, (reader: Reader) => reader.lookup.directory, [Reader]),
    ];
    await expect(app.start()).rejects.toThrow("Lookup");
    app.providers = [lookup, ...app.providers];
    await expect(app.start()).rejects.toThrow(
      "Lookup -> Directory -> Reader -> Lookup",
    );
    app.providers = [lookup, value(port, { find: () => "ok" })];
    await app.start();
    await app.stop();
  });

  it("owns services created by providers once and leaves borrowed instances alone", async () => {
    const events: string[] = [];
    class Resource extends Service {
      constructor(readonly name: string) {
        super();
      }
      override async start() {
        events.push("+" + this.name);
      }
      override async stop() {
        events.push("-" + this.name);
      }
    }
    const name = new Token<string>("name");
    const managed = new Token<Resource>("managed");
    const alias = new Token<Resource>("alias");
    const created = new Token<Resource>("created");
    const borrowed = new Token<Resource>("borrowed");
    const external = new Token<Resource>("external");
    class App extends Application {
      override readonly providers = [
        factory(alias, (resource) => resource, [managed]),
        factory(borrowed, (resource) => resource, [external]),
        value(external, new Resource("outside")),
        factory(created, (resource) => new Resource(resource.name + "-child"), [
          managed,
        ]),
        bind(managed, Resource, [name]),
        value(name, "parent"),
      ];
    }
    const app = new App(settings);
    await app.start();
    await app.stop();
    expect(events).toEqual([
      "+parent",
      "+parent-child",
      "-parent-child",
      "-parent",
    ]);
  });

  it("rejects malformed or asynchronous declarations without relying on type checking", async () => {
    const port = new Token<Directory>("Directory");
    expect(() => Reflect.apply(bind, undefined, [port, Lookup])).toThrow(
      "missing dependencies",
    );
    expect(() =>
      Reflect.apply(value, undefined, [ConfigService, settings.config]),
    ).toThrow("provider key");
    expect(() => new Token(" ")).toThrow("token name");
    class App extends Application {
      override providers: Provider[] = [];
    }
    const app = new App(settings);
    app.providers = [{} as Provider];
    await expect(app.inspect()).rejects.toThrow("Expected a provider");
    app.providers = [
      Reflect.apply(factory, undefined, [
        port,
        async () => {
          throw new Error("async");
        },
      ]),
    ];
    await expect(app.start()).rejects.toThrow("factories must be synchronous");
    app.providers = [
      factory(port, () => {
        throw new Error("adapter failed");
      }),
    ];
    await expect(app.inspect()).rejects.toThrow("adapter failed");
  });
});
