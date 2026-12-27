import { describe, it, expect, vi } from "vitest";
import {
  Application,
  RouteGroup,
  Router,
  Controller,
  Service,
  Validator,
  Guard,
  HttpContext,
  InMemoryLoggerAdapter,
  type StandardSchemaV1,
  type SecuritySchemeObject,
} from "../index";

const info = { title: "Widgets", version: "1" };
const settings = { logger: new InMemoryLoggerAdapter() };

describe("route catalogue and OpenAPI 3.1", () => {
  it("uses the registered classes and the validator input schema without starting resources", async () => {
    const start = vi.fn();
    class Db extends Service {
      override async start() {
        start();
      }
    }
    class Access extends Guard {
      allows() {
        return true;
      }
    }
    const body = {
      "~standard": {
        vendor: "test",
        version: 1,
        validate(value: unknown) {
          return typeof value === "string"
            ? { value: Number(value) }
            : { issues: [{ message: "expected string" }] };
        },
        jsonSchema: {
          input(options: { target: string }) {
            expect(options.target).toBe("draft-2020-12");
            return { type: "string" };
          },
        },
      },
    } satisfies StandardSchemaV1<unknown, number>;
    class Input extends Validator {
      readonly schemas = {
        body,
        query: {
          "~standard": {
            ...body["~standard"],
            validate() {
              return { value: 1 };
            },
            jsonSchema: {
              input() {
                return {
                  properties: { sort: { type: "string" } },
                  required: ["sort"],
                };
              },
            },
          },
        },
      };
    }
    class Items extends Controller {
      show(ctx: HttpContext<"/:id?", Input>) {
        return { count: ctx.validated.body };
      }
    }
    class Routes extends RouteGroup {
      override readonly prefix = "/items";
      register(r: Router) {
        r.post("/:id?", Items, "show", {
          guards: [Access],
          validator: Input,
          docs: {
            summary: "Show",
            tags: ["Items"],
            responses: { 200: "Found" },
          },
        });
      }
    }
    class App extends Application {
      override readonly groups = [Routes];
      override readonly services = [Db];
    }
    const app = new App(settings);
    const catalog = await app.inspect();
    expect(catalog.routes[0]).toMatchObject({
      controller: "Items",
      action: "show",
      guards: ["Access"],
      path: "/items/:id?",
      validated: ["body", "query"],
    });
    expect(Object.isFrozen(catalog.routes[0])).toBe(true);
    const doc = catalog.openApi(info);
    expect(doc.paths["/items/{id}"]?.post).toMatchObject({
      summary: "Show",
      tags: ["Items"],
      responses: { 200: { description: "Found" } },
      parameters: [
        { name: "id", in: "path", required: true },
        { name: "sort", in: "query", required: true },
      ],
      requestBody: {
        content: { "application/json": { schema: { type: "string" } } },
      },
    });
    expect(doc.paths["/items"]?.post?.parameters).toHaveLength(1);
    expect(doc.paths["/health/ready"]?.get?.responses["503"]).toBeDefined();
    expect(start).not.toHaveBeenCalled();
    await app.start();
    try {
      expect((await app.inspect()).openApi(info)).toEqual(doc);
      expect(start).toHaveBeenCalledOnce();
      const response = await app.fetch(
        new Request("http://test/items/1?sort=asc", {
          method: "POST",
          body: JSON.stringify("42"),
          headers: { "content-type": "application/json" },
        }),
      );
      expect(await response.json()).toEqual({ count: 42 });
      expect(
        (await app.fetch(new Request("http://test/openapi.json"))).status,
      ).toBe(404);
    } finally {
      await app.stop();
    }
  });

  it("describes empty and non-empty wildcard matches, with no undocumented endpoints", async () => {
    class Files extends Controller {
      read() {
        return "file";
      }
    }
    class Routes extends RouteGroup {
      register(r: Router) {
        r.get("/files/*tail", Files, "read");
      }
    }
    class App extends Application {
      override readonly groups = [Routes];
    }
    const catalog = await new App({ health: false }).inspect();
    const paths = catalog.openApi(info).paths;
    expect(Object.keys(paths)).toEqual(["/files", "/files/{tail}"]);
    expect(paths["/files/{tail}"]?.get?.["x-stele-wildcard"]).toBe("tail");
  });

  it("rejects ambiguous documentation and excessive expansion without affecting dispatch", async () => {
    class Show extends Controller {
      show() {
        return "ok";
      }
    }
    for (const pattern of ["/:id?", "/:a?/:b?/:c?/:d?/:e?/:f?"]) {
      class Routes extends RouteGroup {
        register(r: Router) {
          r.get(pattern, Show, "show");
          r.get("/", Show, "show");
        }
      }
      class App extends Application {
        override readonly groups = [Routes];
      }
      const catalog = await new App().inspect();
      expect(() => catalog.openApi(info)).toThrow(/Ambiguous|32 variants/);
    }
  });

  it("refuses empty validators before accepting requests", async () => {
    class Missing extends Validator {
      readonly schemas = {};
    }
    class Show extends Controller {
      read() {
        return "hi";
      }
    }
    class Routes extends RouteGroup {
      register(r: Router) {
        r.get("/", Show, "read", { validator: Missing });
      }
    }
    class App extends Application {
      override readonly groups = [Routes];
    }
    await expect(new App().start()).rejects.toThrow("Standard Schema");
  });

  it("includes response schema in OpenAPI operation when responseSchema is set", async () => {
    const responseSchema = {
      "~standard": {
        vendor: "test",
        version: 1,
        validate(value: unknown) {
          return { value };
        },
        jsonSchema: {
          input() {
            return { type: "object", properties: { id: { type: "string" } } };
          },
        },
      },
    } satisfies StandardSchemaV1;
    class Items extends Controller {
      list() {
        return [];
      }
    }
    class Routes extends RouteGroup {
      register(r: Router) {
        r.get("/items", Items, "list", {
          docs: {
            responses: { 200: "OK" },
            responseSchema,
          },
        });
      }
    }
    class App extends Application {
      override readonly groups = [Routes];
    }
    const catalog = await new App({ health: false }).inspect();
    const doc = catalog.openApi(info);
    expect(doc.paths["/items"]?.get?.responses["200"]).toMatchObject({
      description: "OK",
      content: { "application/json": { schema: { type: "object" } } },
    });
  });

  it("includes components.securitySchemes when securitySchemes option is provided", async () => {
    class Items extends Controller {
      list() {
        return [];
      }
    }
    class Routes extends RouteGroup {
      register(r: Router) {
        r.get("/items", Items, "list");
      }
    }
    class App extends Application {
      override readonly groups = [Routes];
    }
    const catalog = await new App({ health: false }).inspect();
    const securitySchemes: Record<string, SecuritySchemeObject> = {
      bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
    };
    const doc = catalog.openApi(info, { securitySchemes });
    expect(doc.components?.securitySchemes).toEqual({
      bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
    });
  });

  it("adds security array to operation when guard name matches a securitySchemes key", async () => {
    class BearerAuth extends Guard {
      allows() {
        return true;
      }
    }
    class SecondFactor extends BearerAuth {}
    class NoAuth extends Guard {
      allows() {
        return true;
      }
    }
    class Items extends Controller {
      secure() {
        return [];
      }
      open() {
        return [];
      }
    }
    class Routes extends RouteGroup {
      register(r: Router) {
        r.get("/both", Items, "secure", { guards: [BearerAuth, SecondFactor] });
        r.get("/secure", Items, "secure", { guards: [BearerAuth] });
        r.get("/open", Items, "open", { guards: [NoAuth] });
      }
    }
    class App extends Application {
      override readonly groups = [Routes];
    }
    const catalog = await new App({ health: false }).inspect();
    const securitySchemes: Record<string, SecuritySchemeObject> = {
      BearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
    };
    expect(() => catalog.openApi(info, { securitySchemes })).toThrow(/SecondFactor/);
    const both = catalog.openApi(info, {securitySchemes: {
      ...securitySchemes, SecondFactor: {type:"apiKey", in:"header", name:"X-Code"},
    }});
    expect(both.paths["/secure"]?.get?.security).toEqual([{ BearerAuth: [] }]);
    expect(both.paths["/open"]?.get?.security).toBeUndefined();
    expect(both.paths["/both"]?.get?.security).toEqual([{BearerAuth: [], SecondFactor: []}]);
  });
});
