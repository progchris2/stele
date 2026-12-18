import { afterAll, beforeAll, expect, test } from "bun:test";
import { Playground } from "../src/application";

const app = new Playground();
beforeAll(() => app.start());
afterAll(() => app.stop());

class Client {
  static get(path: string) {
    return app.fetch(new Request("http://local" + path));
  }
  static post(body: string, type = "application/json", origin = "http://localhost:4321") {
    return app.fetch(new Request("http://local/api/messages", {
      method: "POST", headers: { "content-type": type, origin }, body,
    }));
  }
}

test("greets a decoded name and rejects malformed or unsafe input", async () => {
  expect(await (await Client.get("/api/hello/Zo%C3%AB%20D%27Arc")).json())
    .toEqual({ message: "Hello, Zoë D'Arc!" });
  for (const name of ["%", "%3Cimg%3E", "a".repeat(49), "%20", "a%2Fb"]) {
    expect((await Client.get("/api/hello/" + name)).status).toBe(400);
  }
});

test("resolves only the demo records, with a problem document for a miss", async () => {
  expect(await (await Client.get("/api/users/1")).json()).toEqual({id: 1, name: "Ada Lovelace"});
  expect(await (await Client.get("/api/users/2")).json()).toEqual({id: 2, name: "Grace Hopper"});
  const missing = await Client.get("/api/users/42");
  expect(missing.status).toBe(404);
  expect(missing.headers.get("content-type")).toContain("application/problem+json");
  expect(await missing.json()).toMatchObject({status: 404, code: "USER_NOT_FOUND"});
});

test("requires a bounded JSON object and uses the transformed text", async () => {
  const valid = await Client.post(JSON.stringify({text: "  hello  "}));
  expect(await valid.json()).toEqual({text: "hello", length: 5});
  for (const body of ["", "null", "{", "{}", '{"text":" hi "}', JSON.stringify({text: "a".repeat(121)})]) {
    expect((await Client.post(body)).status).toBe(400);
  }
  expect((await Client.post("plain", "text/plain")).status).toBe(415);
  expect((await Client.post("{}", "application/json", "https://other.invalid")).status).toBe(403);
});

test("exposes the actual three examples through OpenAPI and readiness", async () => {
  const response = await Client.get("/api/openapi.json");
  expect(await response.json()).toMatchObject({
    openapi: "3.1.1",
    paths: {
      "/api/hello/{name}": {get: {summary: expect.any(String)}},
      "/api/users/{id}": {get: {responses: {"404": expect.any(Object)}}},
      "/api/messages": {post: {requestBody: {required: true}}},
    },
  });
  expect((await Client.get("/health/ready")).status).toBe(200);
});
