import { describe, expect, expectTypeOf, it } from "vitest";
import { bufferedRequest, bufferedSize, bufferedBlob } from "../request-body";
import { createTestApplication } from "../../testing/test-application";
import { InMemoryLoggerAdapter, Logger } from "../../services/logger";
import {
  validateInputs,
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
  function admitted(bytes: Uint8Array, contentType = "application/json") {
    const source = new Request("http://test/items/1", {
      method: "POST",
      headers: { "content-type": contentType },
    });
    return bufferedRequest(source, bytes, source.signal);
  }

  const context = {
    method: "POST", pathname: "/items/1", params: {}, query: new URLSearchParams(), body: undefined,
  };

  it("validates measured bytes without materializing another stream", async () => {
    const bytes = new TextEncoder().encode('{"enabled":true}');
    const input = admitted(bytes);
    Object.defineProperty(input, "body", {
      get() { throw new Error("Unnecessary body stream"); },
    });
    expect(await validateInputs({ body: objectBody }, input, context, true, bytes.length))
      .toEqual({ body: { enabled: true } });
    expect(input.bodyUsed).toBe(true);
  });

  it("preserves small binary snapshots, missing media types and actual byte limits", async () => {
    const source = new Request("http://test", { method: "POST" });
    const blob = new Blob([new Uint8Array([0, 0xff, 1])], { type: "text/plain" });
    const binary = bufferedBlob(source, blob, source.signal);
    expect(binary.headers.has("content-type")).toBe(false);
    expect(bufferedSize(binary)).toBe(3);
    expect(await binary.bytes()).toEqual(new Uint8Array([0, 0xff, 1]));
    source.headers.set("content-type", "application/json");
    const small = bufferedBlob(source, new Blob(['{"enabled":true}']), source.signal);
    await expect(validateInputs({ body: objectBody }, small, context, true, 5))
      .rejects.toMatchObject({ status: 413, code: "PAYLOAD_TOO_LARGE" });
    const bad = bufferedBlob(source, new Blob([new Uint8Array([34, 255, 34])]), source.signal);
    await expect(validateInputs({ body: objectBody }, bad, context, true, 3))
      .rejects.toMatchObject({ status: 400, code: "INVALID_JSON" });
  });

  it("keeps an exact large JSON snapshot for private and borrowed buffers", async () => {
    const req = new Request("http://test", { method: "POST", headers: { "content-type": "application/json" } });
    const data = { value: "é".repeat(524_288) };
    const source = new TextEncoder().encode(JSON.stringify(data));
    const schemas = { body: schema((value) => ({ value })) };
    for (const ownership of ["owned", "borrowed"] as const) {
      const bytes = source.slice();
      const request = bufferedRequest(req, bytes, req.signal, ownership);
      if (ownership === "borrowed") bytes.fill(0);
      else expect(bytes.byteLength).toBe(0);
      expect(await validateInputs(schemas, request, context, true, source.length)).toEqual({ body: data });
      expect(request.bodyUsed).toBe(true);
    }
    source[source.length - 4] = 0xff;
    const length = source.length;
    const bad = bufferedRequest(req, source, req.signal, "owned");
    await expect(validateInputs(schemas, bad, context, true, length)).rejects.toMatchObject({ status: 400, code: "INVALID_JSON" });
  });

  it("releases only an owned full buffer after the request takes its snapshot", async () => {
    const source = new Request("http://test/items/1", { method: "POST" });
    const data = "x".repeat(12_000);
    const owned = new TextEncoder().encode(data);
    const input = bufferedRequest(source, owned, source.signal, "owned");
    expect(owned.buffer.byteLength).toBe(0);
    expect(await input.text()).toBe(data);

    const other = new TextEncoder().encode("a" + data + "z");
    const view = bufferedRequest(source, other.subarray(1, -1), source.signal, "owned");
    expect(await view.text()).toBe(data);
    expect(other.byteLength).toBe(12_002);
    const borrowed = bufferedRequest(source, other, source.signal);
    expect(await borrowed.text()).toBe("a" + data + "z");
    expect(other.byteLength).toBe(12_002);
  });

  it("parses a verified large JSON body without exporting another byte array", async () => {
    const value = { enabled: true, note: "é💡".repeat(2000) };
    const encode = (s: string) => new TextEncoder().encode(s);
    const bytes = encode("\uFEFF" + JSON.stringify(value));
    const input = admitted(bytes, "application/vnd.api+json; charset=UTF-8");
    Object.defineProperty(input, "bytes", {
      value() { throw new Error("Unnecessary second array of body bytes"); },
    });
    const schemas = { body: schema((data) => ({ value: data })) };
    expect(await validateInputs(schemas, input, context, true, bytes.byteLength))
      .toEqual({ body: value });
    expect(input.bodyUsed).toBe(true);
    await expect(validateInputs(schemas, admitted(bytes), context, true, bytes.byteLength - 1))
      .rejects.toMatchObject({ status: 413, code: "PAYLOAD_TOO_LARGE" });
    const changed = admitted(bytes);
    changed.headers.set("content-type", "application/bad value+json");
    await expect(validateInputs(schemas, changed, context))
      .rejects.toMatchObject({ status: 415, code: "UNSUPPORTED_MEDIA_TYPE" });
  });

  it("rejects malformed UTF-8 even inside a large quoted JSON string", async () => {
    const bytes = new TextEncoder().encode(JSON.stringify("a".repeat(12000)));
    bytes[8000] = 0xff;
    const schemas = { body: schema((data) => ({ value: data })) };
    await expect(validateInputs(schemas, admitted(bytes), context))
      .rejects.toMatchObject({ status: 400, code: "INVALID_JSON" });
    const broken = new TextEncoder().encode('{"x":' + " ".repeat(12000));
    await expect(validateInputs(schemas, admitted(broken), context))
      .rejects.toMatchObject({ status: 400, code: "INVALID_JSON" });
  });

  it("checks the validation limit independently and rejects malformed UTF-8", async () => {
    const input = admitted(new TextEncoder().encode('{"enabled":true}'));
    await expect(validateInputs({ body: objectBody }, input, context, true, 15))
      .rejects.toMatchObject({ status: 413, code: "PAYLOAD_TOO_LARGE" });
    const invalid = admitted(new Uint8Array([34, 0xc3]));
    await expect(validateInputs({ body: objectBody }, invalid, context))
      .rejects.toMatchObject({ status: 400, code: "INVALID_JSON" });
    const valid = admitted(new TextEncoder().encode('\uFEFF{"enabled":true}'));
    await expect(validateInputs({ body: objectBody }, valid, context))
      .resolves.toEqual({ body: { enabled: true } });
  });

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
