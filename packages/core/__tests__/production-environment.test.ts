import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "bun:test";
import type { ConfigSource } from "../services/config.service";
import { prepareProductionEnvironment } from "../services/production-environment";

const dirs: string[] = [];
afterEach(() =>
  dirs
    .splice(0)
    .forEach((dir) => rmSync(dir, { recursive: true, force: true })),
);
function fixture(): ConfigSource {
  const dir = mkdtempSync(join(tmpdir(), "oidc-o2-"));
  dirs.push(dir);
  for (const name of ["redis", "postgres", "key"])
    writeFileSync(join(dir, name), "synthetic_fixture\n");
  return {
    NODE_ENV: "production",
    OIDC_SECURITY_EPOCH: "e".repeat(40),
    PUBLIC_HOST: "auth.example.test",
    POSTGRES_USER: "auth",
    POSTGRES_DB: "auth",
    POSTGRES_PASSWORD_FILE: join(dir, "postgres"),
    REDIS_PASSWORD_FILE: join(dir, "redis"),
    OIDC_SIGNING_KEY_PATH: join(dir, "key"),
    OIDC_SIGNING_KEY_KID: "fixture",
    OIDC_SIGNING_KEY_ALG: "RS256",
  };
}
describe("standalone production environment", () => {
  it("loads file secrets and derives a consistent HTTPS issuer and DB URL", () => {
    const env = fixture();
    prepareProductionEnvironment(env);
    expect(env.OIDC_ISSUER).toBe("https://auth.example.test");
    expect(env.REDIS_PASSWORD).toBe("synthetic_fixture");
    expect(env.DATABASE_URL).toBe(
      "postgresql://auth:synthetic_fixture@postgres:5432/auth",
    );
  });
  it.each([
    "https://auth.example",
    "auth.example/path",
    "auth.example:443",
    "auth.example\n}",
    "127.0.0.1",
    "*.example.test",
  ])("rejects host injection %s", (host) => {
    expect(() =>
      prepareProductionEnvironment({ ...fixture(), PUBLIC_HOST: host }),
    ).toThrow("PUBLIC_HOST");
  });
  it("rejects inconsistent issuer", () => {
    expect(() =>
      prepareProductionEnvironment({
        ...fixture(),
        OIDC_ISSUER: "https://other.example",
      }),
    ).toThrow("OIDC_ISSUER");
  });
  it("rejects empty, malformed, missing and conflicting secrets without exposing values", () => {
    const env = fixture();
    writeFileSync(env.REDIS_PASSWORD_FILE!, "");
    expect(() => prepareProductionEnvironment(env)).toThrow(
      "nonempty base64url",
    );
    writeFileSync(env.REDIS_PASSWORD_FILE!, "secret with spaces");
    expect(() => prepareProductionEnvironment(env)).toThrow(
      "nonempty base64url",
    );
    env.REDIS_PASSWORD_FILE = "/nonexistent-o2-fixture";
    expect(() => prepareProductionEnvironment(env)).toThrow(
      "Cannot read REDIS_PASSWORD_FILE",
    );
    env.REDIS_PASSWORD = "synthetic";
    expect(() => prepareProductionEnvironment(env)).toThrow("Conflicting");
  });
  it("rejects production without an external security epoch", () => {
    expect(() =>
      prepareProductionEnvironment({ NODE_ENV: "production" }),
    ).toThrow("OIDC_SECURITY_EPOCH");
  });
  it("leaves non-standalone deployments unchanged", () => {
    const env = {
      NODE_ENV: "production",
      DATABASE_URL: "synthetic",
      OIDC_SECURITY_EPOCH: "e".repeat(40),
    };
    prepareProductionEnvironment(env);
    expect(env.DATABASE_URL).toBe("synthetic");
  });
});
