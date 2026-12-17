import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { withDeadline } from "../services/deadline";
import { Metrics, metrics, routeLabel } from "../services/metrics";
import { ConfigService } from "../services/config.service";
import { createLogger } from "../services/logger";
import { CompositeApplicationModule } from "../modules/composite-application-module";

describe("operational budgets", () => {
  it("bounds a hung operation and preserves its original rejection", async () => {
    await expect(
      withDeadline(() => new Promise(() => {}), 10),
    ).rejects.toThrow("deadline");
    const original = new Error("original");
    await expect(
      withDeadline(async () => {
        throw original;
      }, 10),
    ).rejects.toBe(original);
  });

  it("retains earlier dependencies while a consumer remains hung", async () => {
    const calls: string[] = [];
    const composite = new CompositeApplicationModule([{
      name: "test", getRouteHandlers: async () => ({}),
      getResources: () => [
        { name: "first", start: async () => {}, stop: async () => { calls.push("first"); } },
        { name: "hung", start: async () => {}, stop: () => { calls.push("hung"); return new Promise(() => {}); } },
      ],
    }]);
    await composite.start();
    await expect(composite.stop()).rejects.toBeInstanceOf(AggregateError);
    expect(calls).toEqual(["hung"]);
    expect(composite.hasPendingCleanup()).toBe(true);
  });

  it("production logs discard secrets in message, error, SQL bindings and nested headers", () => {
    const chunks: string[] = [];
    const destination = new Writable({ write(chunk, _, callback) { chunks.push(chunk.toString()); callback(); } });
    const logger = createLogger(new ConfigService({ NODE_ENV: "production" }), { destination });
    const secret = "synthetic-password-token-secret";
    logger.error(secret, new Error(`postgres binding ${secret}`), {
      password: secret, token: secret, headers: { authorization: secret }, sql: secret,
      bindings: [secret], requestId: secret, pathname: `/oauth2/token?secret=${secret}`,
    });
    logger.info("HTTP request", { requestId: "00000000-0000-4000-8000-000000000000", password: secret });
    expect(chunks.join("")).not.toContain(secret);
    expect(JSON.parse(chunks[0]!)).toMatchObject({ msg: "application_event", code: "INTERNAL_ERROR" });
    expect(JSON.parse(chunks[1]!)).toMatchObject({ msg: "http_request", requestId: "00000000-0000-4000-8000-000000000000" });
  });

  it("bounds and escapes pattern and method labels across registrations", () => {
    const registry = new Metrics();
    const pattern = '/items/"quoted"';
    registry.registerRoute(pattern);
    registry.observe(pattern, 200, 0.1, "private-method");
    for (let i = 0; i < 1100; i++) registry.registerRoute("/route/" + i);
    registry.observe("/route/1099", 404, 0.1, "GET");
    const output = registry.render();
    expect(output).toContain('route="/items/\\"quoted\\""');
    expect(output).not.toContain("private-method");
    expect(output).not.toContain("/route/1099");
    expect(output).toContain('route="other",status="4xx"');
  });

  it("exports bounded labels, no URL, identifiers, credentials or query values", () => {
    const secret = "synthetic-secret";
    const label = routeLabel(`https://example.test/oauth2/token?token=${secret}`);
    expect(label).toBe("token");
    expect(routeLabel(`https://example.test/${secret}`)).toBe("other");
    metrics.observe(secret, 500, 0.05);
    metrics.observe(label, 200, 0.1);
    const output = metrics.render();
    expect(output).not.toContain(secret);
    expect(output).toContain('route="token",status="2xx"');
    expect(output).toContain('le="+Inf"');
  });
});
