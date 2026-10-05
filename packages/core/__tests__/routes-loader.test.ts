import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { RoutesLoader } from "@stele/router/routes-loader";

const yamlOne = `
routes:
  - method: GET
    path: /hello
    status: 200
    body:
      message: hello
`;

const yamlTwo = `
routes:
  - method: GET
    path: /items/:id?
    response:
      status: 200
      json:
        id: "{{params.id}}"
        message: item
`;

describe("RoutesLoader", () => {
  it("loads and merges multiple yaml files", async () => {
    const dir = await mkdtemp(join(tmpdir(), "chat-api-"));
    const first = join(dir, "routes.yml");
    const second = join(dir, "routes.extra.yml");

    await writeFile(first, yamlOne, "utf8");
    await writeFile(second, yamlTwo, "utf8");

    const routes = await new RoutesLoader([first, second]).load();

    expect(routes).toHaveLength(2);
    expect(routes.map((route) => `${route.method} ${route.path}`)).toEqual([
      "GET /hello",
      "GET /items/:id?",
    ]);
  });
});
