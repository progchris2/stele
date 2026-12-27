import { expect, test } from "bun:test";
import { Application, ConfigService } from "stele-core";
import { InMemory{{name}}Repository } from "{{memoryPath}}";
import { {{name}}Routes } from "{{routesPath}}";
import { {{camel}}Providers } from "{{providersPath}}";
{{unitImport}}

const fields = {{example}};
const replacement = {{replacement}};

test("{{name}} creation and lookup", async () => {
  const repository = new InMemory{{name}}Repository();
  const id = crypto.randomUUID();
  const item = {{unitCreate}};
  expect(item).toEqual({ id, ...fields });
  expect(await repository.findById(id)).toEqual(item);
  expect(await repository.delete(id)).toBe(true);
  expect(await repository.findById(id)).toBeUndefined();
});

class TestApplication extends Application {
  override readonly groups = [{{name}}Routes];
  override readonly providers = {{camel}}Providers(this.providerConfig);
}

// Use dedicated test databases with the schema already applied.
const drivers = {{drivers}} as const;
for (const driver of drivers) {
  const url = String(driver) === "mongodb" ? process.env.STELE_TEST_MONGODB_URL : process.env.STELE_TEST_DATABASE_URL;
  test.skipIf(driver !== "memory" && !url)("{{name}} HTTP CRUD on " + driver, async () => {
    const config = new ConfigService({
      PERSISTENCE_DRIVER: driver,
      DATABASE_URL: url,
      MONGODB_URL: url,
    });
    const app = new TestApplication({ config });
    const request = (method: string, suffix = "", body?: unknown) =>
      app.fetch(new Request("http://local/{{plural}}" + suffix, {
        method,
        ...(body === undefined ? {} : {
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      }));
    const created = new Set<string>();
    await app.start();
    try {
      expect((await request("POST", "", {})).status).toBe(400);
      expect((await request("POST", "", { ...fields, id: "client" })).status).toBe(400);
      expect((await request("GET", "?page=0")).status).toBe(400);
      expect((await request("GET", "?perPage=101")).status).toBe(400);
      for (let i = 0; i < 2; i++) {
        const response = await request("POST", "", fields);
        expect(response.status).toBe(201);
        const { id } = await response.json() as { id: string };
        created.add(id);
        expect(response.headers.get("location")).toBe("/{{plural}}/" + id);
        expect(await (await request("GET", "/" + id)).json()).toEqual({ id, ...fields });
      }
      const page = await request("GET", "?page=2&perPage=1");
      expect(page.status).toBe(200);
      const result = await page.json() as { page: number; total: number; data: unknown[] };
      expect(result.page).toBe(2);
      expect(result.data).toHaveLength(1);
      expect(result.total).toBeGreaterThanOrEqual(2);
      for (const id of created) {
        const suffix = "/" + id;
        expect((await request("PUT", suffix, {})).status).toBe(400);
        const update = await request("PUT", suffix, replacement);
        expect(update.status).toBe(200);
        expect(await update.json()).toEqual({ id, ...replacement });
        expect(await (await request("GET", suffix)).json()).toEqual({ id, ...replacement });
        expect((await request("DELETE", suffix)).status).toBe(204);
        created.delete(id);
        expect((await request("GET", suffix)).status).toBe(404);
        expect((await request("PUT", suffix, fields)).status).toBe(404);
        expect((await request("DELETE", suffix)).status).toBe(404);
      }
    } finally {
      try {
        for (const id of created) await request("DELETE", "/" + id);
      } finally {
        await app.stop();
      }
    }
  });
}
