import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  exportJWK,
  generateKeyPair,
  SignJWT,
} from "jose";
import { ConfigService, HttpContext } from "stele-core";

// We test AuthGuard directly by mocking the JWKS endpoint
describe("AuthGuard", () => {
  let privateKey: CryptoKey;
  let publicKey: CryptoKey;
  const iss = "https://auth.example.com";
  const aud = "my-api";
  const jwksUrl = "https://auth.example.com/.well-known/jwks.json";

  beforeAll(async () => {
    const pair = await generateKeyPair("RS256");
    privateKey = pair.privateKey;
    publicKey = pair.publicKey;
  });

  async function signToken(overrides: {
    exp?: number;
    iss?: string;
    aud?: string | string[];
    privateKey?: CryptoKey;
  } = {}) {
    const key = overrides.privateKey ?? privateKey;
    const builder = new SignJWT({ sub: "user-1" })
      .setProtectedHeader({ alg: "RS256" })
      .setIssuer(overrides.iss ?? iss)
      .setAudience(overrides.aud ?? aud);

    if (overrides.exp !== undefined) {
      builder.setExpirationTime(overrides.exp);
    } else {
      builder.setExpirationTime("1h");
    }

    return builder.sign(key);
  }

  function makeContext(token?: string): HttpContext<"/api"> {
    const headers: Record<string, string> = {};
    if (token !== undefined) {
      headers["authorization"] = `Bearer ${token}`;
    }
    const request = new Request("http://localhost/api", { headers });
    return new HttpContext<"/api">(request, {}, new URLSearchParams(), "req-1", "/api");
  }

  async function makeGuard(jwksOverride?: object) {
    const { AuthGuard } = await import("../src/auth.guard");

    // Build a JWKS payload
    const jwk = await exportJWK(publicKey);
    jwk.use = "sig";
    jwk.alg = "RS256";
    jwk.kid = "key-1";
    const jwks = jwksOverride ?? { keys: [jwk] };

    // Patch global fetch to serve our JWKS
    const originalFetch = global.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url;
      if (url === jwksUrl || url.startsWith("https://auth.example.com")) {
        return new Response(JSON.stringify(jwks), {
          headers: { "content-type": "application/json" },
        });
      }
      return originalFetch(input, init);
    });

    const config = new ConfigService({
      JWKS_URL: jwksUrl,
      JWT_ISSUER: iss,
      JWT_AUDIENCE: aud,
    });

    return new AuthGuard(config);
  }

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  it("valid token → allows() returns true and state has payload", async () => {
    const guard = await makeGuard();
    const token = await signToken();
    const ctx = makeContext(token);

    const result = await guard.allows(ctx);
    expect(result).toBe(true);
    expect(ctx.state.get("auth")).toMatchObject({ sub: "user-1", iss });
  });

  it("requires a Bearer scheme and an expiration time", async () => {
    const guard = await makeGuard();
    const raw = makeContext();
    raw.headers.set("authorization", await signToken());
    expect(await guard.allows(raw)).toBe(false);
    const noExpiry = await new SignJWT({ sub:"user" }).setProtectedHeader({ alg: "RS256" })
      .setIssuer(iss).setAudience(aud).sign(privateKey);
    expect(await guard.allows(makeContext(noExpiry))).toBe(false);
  });

  it("expired token → allows() returns false", async () => {
    const guard = await makeGuard();
    // Sign a token that expired 1 hour ago using a numeric timestamp
    const exp = Math.floor(Date.now() / 1000) - 3600;
    const token = await new SignJWT({ sub: "user-1" })
      .setProtectedHeader({ alg: "RS256" })
      .setIssuer(iss)
      .setAudience(aud)
      .setExpirationTime(exp)
      .sign(privateKey);
    const ctx = makeContext(token);

    const result = await guard.allows(ctx);
    expect(result).toBe(false);
  });

  it("wrong issuer → allows() returns false", async () => {
    const guard = await makeGuard();
    const token = await signToken({ iss: "https://wrong.example.com" });
    const ctx = makeContext(token);

    const result = await guard.allows(ctx);
    expect(result).toBe(false);
  });

  it("wrong audience → allows() returns false", async () => {
    const guard = await makeGuard();
    const token = await signToken({ aud: "wrong-api" });
    const ctx = makeContext(token);

    const result = await guard.allows(ctx);
    expect(result).toBe(false);
  });

  it("no Authorization header → allows() returns false", async () => {
    const guard = await makeGuard();
    const ctx = makeContext();

    const result = await guard.allows(ctx);
    expect(result).toBe(false);
  });

  it("JWKS rotation: guard verifies tokens after key rotation", async () => {
    const { AuthGuard } = await import("../src/auth.guard");

    // Generate new key pair (the "new" key after rotation)
    const newPair = await generateKeyPair("RS256");

    // Build initial JWKS with old key only
    const oldJwk = await exportJWK(publicKey);
    oldJwk.use = "sig";
    oldJwk.alg = "RS256";
    oldJwk.kid = "key-old";

    // Build new JWKS with new key only (simulating a rotation where old key is removed)
    const newJwk = await exportJWK(newPair.publicKey);
    newJwk.use = "sig";
    newJwk.alg = "RS256";
    newJwk.kid = "key-new";

    // Phase 1: guard using old JWKS verifies tokens signed by old key
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url;
      if (url === jwksUrl || url.startsWith("https://auth.example.com")) {
        return new Response(JSON.stringify({ keys: [oldJwk] }), {
          headers: { "content-type": "application/json" },
        });
      }
      return Response.error();
    });

    const config1 = new ConfigService({
      JWKS_URL: jwksUrl,
      JWT_ISSUER: iss,
      JWT_AUDIENCE: aud,
    });
    const guard1 = new AuthGuard(config1);

    const oldToken = await signToken();
    expect(await guard1.allows(makeContext(oldToken))).toBe(true);

    // Rotate the endpoint behind the same guard, after the JWKS refresh cooldown.
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url;
      if (url === jwksUrl || url.startsWith("https://auth.example.com")) {
        return new Response(JSON.stringify({ keys: [newJwk] }), {
          headers: { "content-type": "application/json" },
        });
      }
      return Response.error();
    });

    const newToken = await new SignJWT({ sub: "user-new" })
      .setProtectedHeader({ alg: "RS256", kid: "key-new" })
      .setIssuer(iss)
      .setAudience(aud)
      .setExpirationTime("1h")
      .sign(newPair.privateKey);

    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 31_000);
    try {
      expect(await guard1.allows(makeContext(newToken))).toBe(true);
      expect(await guard1.allows(makeContext(oldToken))).toBe(false);
    } finally {
      clock.mockRestore();
    }
  });
});
