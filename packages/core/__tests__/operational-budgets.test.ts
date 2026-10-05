import { Writable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { withDeadline } from "../services/deadline";
import { metrics, routeLabel } from "../services/metrics";
import { ConfigService } from "../services/config.service";
import { createLogger } from "../services/logger";
import { CompositeApplicationModule } from "../modules/composite-application-module";

afterEach(() => vi.useRealTimers());

describe("operational budgets", () => {
  it("bounds a hung operation and preserves its original rejection", async () => {
    vi.useFakeTimers();
    const rejected = expect(withDeadline(() => new Promise(() => {}), 10)).rejects.toThrow("deadline");
    await vi.advanceTimersByTimeAsync(10);
    await rejected;
    const original = new Error("original");
    await expect(withDeadline(async () => { throw original; }, 10)).rejects.toBe(original);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("continues reverse cleanup after a hung dependency", async () => {
    vi.useFakeTimers();
    const calls: string[] = [];
    const composite = new CompositeApplicationModule([{
      name: "test", getRouteHandlers: async () => ({}),
      getResources: () => [
        { name: "first", start: async () => {}, stop: async () => { calls.push("first"); } },
        { name: "hung", start: async () => {}, stop: () => { calls.push("hung"); return new Promise(() => {}); } },
      ],
    }]);
    await composite.start();
    const stopped = expect(composite.stop()).rejects.toBeInstanceOf(AggregateError);
    await vi.advanceTimersByTimeAsync(3_000);
    await stopped;
    expect(calls).toEqual(["hung", "first"]);
    expect(vi.getTimerCount()).toBe(0);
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
