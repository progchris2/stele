import { describe, expect, expectTypeOf, it } from "vitest";
import { createTestApplication } from "../../testing/test-application";
import { InMemoryLoggerAdapter, Logger } from "../../services/logger";
import {
  validated,
  withValidation,
  type StandardSchemaV1,
} from "../validation";

type Schema<T> = StandardSchemaV1<unknown, T>;

type FakeOfficialSchema<Input, Output> = Readonly<{
  "~standard": Readonly<{
    version: 1;
    vendor: string;
    validate: (value: unknown) =>
      | Readonly<{
          value?: Output | undefined;
          issues?: ReadonlyArray<{
            message: string;
            path?: ReadonlyArray<PropertyKey | Readonly<{ key: PropertyKey }>> | undefined;
          }> | undefined;
        }>
      | Promise<
          Readonly<{
            value?: Output | undefined;
            issues?: ReadonlyArray<{
              message: string;
              path?: ReadonlyArray<PropertyKey | Readonly<{ key: PropertyKey }>> | undefined;
            }> | undefined;
          }>
        >;
    types?: Readonly<{ input: Input; output: Output }> | undefined;
  }>;
}>;

const fakeOfficialSchema: FakeOfficialSchema<string, number> = {
  "~standard": {
    version: 1,
    vendor: "official-shape",
    validate: () => ({ value: 1, issues: undefined }),
    types: undefined,
  },
};
const structurallyCompatibleSchema: StandardSchemaV1<string, number> = fakeOfficialSchema;
void structurallyCompatibleSchema;

function schema<T>(validate: StandardSchemaV1<unknown, T>["~standard"]["validate"]): Schema<T> {
  return { "~standard": { version: 1, vendor: "test", validate } };
}

const objectBody = schema<{ enabled: boolean }>((value) =>
  typeof value === "object" && value !== null && (value as { enabled?: unknown }).enabled === true
    ? { value: { enabled: true } }
    : { issues: [{ message: "private enabled issue", path: ["enabled"] }] },
);

async function request(handler: ReturnType<typeof withValidation>, input: Request): Promise<Response> {
  const logger = new Logger(new InMemoryLoggerAdapter("error"));
  const application = await createTestApplication({
    logger,
    routes: [{ method: "POST", path: "/items/:id", handle: handler }],
  });
  try {
    return await application.fetch(input);
  } finally {
    await application.close();
  }
}

describe("VAL01 route validation", () => {
  it("infers transformed output types and exposes all normalized inputs", async () => {
    const handler = withValidation(
      {
        body: schema(async (input) => ({ value: { count: Number((input as { count: string }).count) } })),
        query: schema((input) => ({ value: input as Record<string, string | string[]> })),
        params: schema((input) => ({ value: { itemId: Number((input as Record<string, string>).id) } })),
        headers: schema((input) => ({ value: input as Record<string, string> })),
      },
      (_request, context) => {
        expectTypeOf(context.validated.body).toEqualTypeOf<{ count: number }>();
        expectTypeOf(context.validated.params).toEqualTypeOf<{ itemId: number }>();
        expect(context.body).toBeUndefined();
        expect(context.query).toBeInstanceOf(URLSearchParams);
        return Response.json(context.validated);
      },
    );

    const response = await request(handler, new Request("http://test/items/42?tag=a&tag=b&false=false", {
      method: "POST",
      headers: { "Content-Type": "application/vnd.api+json; charset=utf-8", "X-Trace": "one" },
      body: JSON.stringify({ count: "7" }),
    }));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      body: { count: 7 },
      params: { itemId: 42 },
      query: { tag: ["a", "b"], false: "false" },
      headers: { "x-trace": "one" },
    });
  });

  it("does not consume a body when no body schema is configured", async () => {
    const handler = validated({}, async (rawRequest, context) => {
      expect(context.validated).toEqual({});
      return new Response(await rawRequest.text());
    });
    const response = await request(handler, new Request("http://test/items/1", { method: "POST", body: "still-readable" }));
    expect(await response.text()).toBe("still-readable");
  });

  it("accepts own success values including undefined and explicit undefined issues", async () => {
    const outputs: unknown[] = [];
    for (const result of [{ value: undefined }, { value: undefined, issues: undefined }]) {
      const body = schema(() => result);
      const response = await request(withValidation({ body }, (_request, context) => {
        outputs.push(context.validated.body);
        return new Response(null, { status: 204 });
      }), new Request("http://test/items/1", { method: "POST" }));
      expect(response.status).toBe(204);
    }
    expect(outputs).toEqual([undefined, undefined]);
  });

  it("gives non-empty issues precedence over a value", async () => {
    const body = schema(() => ({ value: "must-not-pass", issues: [{ message: "private conflict" }] } as never));
    const response = await request(withValidation({ body }, () => new Response("no")),
      new Request("http://test/items/1", { method: "POST" }));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("validates undefined for a zero-length body", async () => {
    const body = schema((input) => input === undefined ? { value: "empty" } : { issues: [{ message: "secret" }] });
    const response = await request(withValidation({ body }, (_request, context) => new Response(context.validated.body)),
      new Request("http://test/items/1", { method: "POST" }));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("empty");
  });

  it.each([
    ["invalid JSON", new Request("http://test/items/1", { method: "POST", headers: { "content-type": "application/json" }, body: "{" }), 400, "INVALID_JSON"],
    ["missing media type", new Request("http://test/items/1", { method: "POST", body: "{}" }), 415, "UNSUPPORTED_MEDIA_TYPE"],
    ["unsupported media type", new Request("http://test/items/1", { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" }), 415, "UNSUPPORTED_MEDIA_TYPE"],
    ["oversized body", new Request("http://test/items/1", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ value: "x".repeat(16_384) }) }), 413, "PAYLOAD_TOO_LARGE"],
  ])("returns typed Problem Details for %s", async (_name, input, status, code) => {
    const response = await request(withValidation({ body: objectBody }, () => new Response("unreachable")), input);
    expect(response.status).toBe(status);
    expect(response.headers.get("content-type")).toBe("application/problem+json");
    expect(await response.json()).toMatchObject({ status, code });
  });

  it("normalizes query and headers into null-prototype records with dangerous keys preserved", async () => {
    const passthrough = schema<Record<string, string | string[]>>((value) => ({ value: value as Record<string, string | string[]> }));
    const headers = schema<Record<string, string>>((value) => ({ value: value as Record<string, string> }));
    const handler = withValidation({ query: passthrough, headers }, (_request, context) => {
      expect(Object.getPrototypeOf(context.validated.query)).toBeNull();
      expect(Object.getPrototypeOf(context.validated.headers)).toBeNull();
      expect(Object.hasOwn(context.validated.query, "__proto__")).toBe(true);
      expect(Object.hasOwn(context.validated.query, "constructor")).toBe(true);
      expect(Object.hasOwn(context.validated.query, "toString")).toBe(true);
      expect(context.validated.query.__proto__).toEqual(["first", "second"]);
      expect(context.validated.query.constructor).toBe("ctor");
      expect(context.validated.query.toString).toBe("string-key");
      expect(Object.hasOwn(context.validated.headers, "__proto__")).toBe(true);
      expect(context.validated.headers.__proto__).toBe("header-value");
      return new Response("ok");
    });
    const requestHeaders = new Headers();
    requestHeaders.set("__proto__", "header-value");
    const response = await request(handler, new Request(
      "http://test/items/1?__proto__=first&constructor=ctor&toString=string-key&__proto__=second",
      { method: "POST", headers: requestHeaders },
    ));
    expect(response.status).toBe(200);
  });

  it("returns a private generic 400 for schema issues", async () => {
    const adapter = new InMemoryLoggerAdapter();
    const logger = new Logger(adapter);
    const application = await createTestApplication({
      logger,
      routes: [{ method: "POST", path: "/items/:id", handle: withValidation({ body: objectBody }, () => new Response("no")) }],
    });
    try {
      const response = await application.fetch(new Request("http://test/items/1?token=secret", {
        method: "POST", headers: { "content-type": "application/json" }, body: "{\"enabled\":false}",
      }));
      const text = await response.text();
      expect(response.status).toBe(400);
      expect(JSON.parse(text)).toMatchObject({ code: "VALIDATION_ERROR", detail: "Request validation failed." });
      expect(text).not.toContain("enabled");
      expect(JSON.stringify(adapter.entries)).not.toContain("private enabled issue");
    } finally {
      await application.close();
    }
  });

  it.each([
    schema(() => { throw new Error("schema secret"); }),
    schema(() => ({}) as never),
    schema(() => ({ issues: [] })),
    schema(() => Object.create({ value: "inherited" }) as { value: string }),
    schema(() => Object.create({ issues: [{ message: "inherited" }] }) as { issues: StandardSchemaV1.Issue[] }),
  ])("treats schema failures and malformed results as unknown 500 errors", async (body) => {
    const response = await request(withValidation({ body }, () => new Response("no")), new Request("http://test/items/1", {
      method: "POST", headers: { "content-type": "application/json" }, body: "{}",
    }));
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
  });
});
