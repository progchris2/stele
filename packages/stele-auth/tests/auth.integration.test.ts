import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  exportJWK,
  generateKeyPair,
  SignJWT,
} from "jose";
import {
  Application,
  ConfigService,
  Controller,
  HttpContext,
  RouteGroup,
  Router,
} from "stele-core";
import type { Inject } from "stele-core";
import { AuthGuard } from "stele-auth";
import type { JWTPayload } from "stele-auth";

const iss = "https://auth.example.com";
const aud = "my-api";
const jwksUrl = "https://auth.example.com/.well-known/jwks.json";

class MeController extends Controller {
  static readonly inject = [] as const satisfies Inject<typeof MeController>;
  constructor() { super(); }

  handle(ctx: HttpContext): Response {
    const auth = ctx.state.get("auth") as JWTPayload | undefined;
    return Response.json({ sub: auth?.sub ?? null });
  }
}

class ApiGroup extends RouteGroup {
  override readonly guards = [AuthGuard];

  register(router: Router): void {
    router.get("/protected", MeController, "handle");
  }
}

class TestApp extends Application {
  override readonly groups = [ApiGroup];
}

describe("AuthGuard integration", () => {
  let privateKey: CryptoKey;
  let app: TestApp;

  beforeAll(async () => {
    const pair = await generateKeyPair("RS256");
    privateKey = pair.privateKey;

    const jwk = await exportJWK(pair.publicKey);
    jwk.use = "sig";
    jwk.alg = "RS256";
    jwk.kid = "key-1";
    const jwks = { keys: [jwk] };

    const originalFetch = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url;
      if (url === jwksUrl || url.startsWith("https://auth.example.com")) {
        return new Response(JSON.stringify(jwks), {
          headers: { "content-type": "application/json" },
        });
      }
      return originalFetch(input, init);
    });

    app = new TestApp({
      config: new ConfigService({
        JWKS_URL: jwksUrl,
        JWT_ISSUER: iss,
        JWT_AUDIENCE: aud,
      }),
    });
    await app.listen(0);
  });

  afterAll(async () => {
    await app.stop();
    vi.unstubAllGlobals();
  });

  it("GET without token → 403", async () => {
    const response = await fetch(`http://localhost:${app.port}/protected`);
    expect(response.status).toBe(403);
  });

  it("GET with valid Bearer token → 200", async () => {
    const token = await new SignJWT({ sub: "user-1" })
      .setProtectedHeader({ alg: "RS256", kid: "key-1" })
      .setIssuer(iss)
      .setAudience(aud)
      .setExpirationTime("1h")
      .sign(privateKey);

    const response = await fetch(`http://localhost:${app.port}/protected`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(200);
    const body = await response.json() as { sub: string };
    expect(body.sub).toBe("user-1");
  });
});
