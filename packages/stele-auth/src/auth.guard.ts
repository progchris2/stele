import {
  type JWTPayload,
  createRemoteJWKSet,
  jwtVerify,
} from "jose";
import { ConfigService, Guard, HttpContext } from "stele-core";
import type { Inject } from "stele-core";

export type { JWTPayload };

export class AuthGuard extends Guard {
  static readonly inject = [ConfigService] as const satisfies Inject<
    typeof AuthGuard
  >;

  private readonly keySet: ReturnType<typeof createRemoteJWKSet>;
  private readonly issuer: string | undefined;
  private readonly audience: string | undefined;

  constructor(config: ConfigService) {
    super();
    const jwksUrl = config.getOrThrow("JWKS_URL");
    this.keySet = createRemoteJWKSet(new URL(jwksUrl));
    this.issuer = config.get("JWT_ISSUER");
    this.audience = config.get("JWT_AUDIENCE");
  }

  async allows(ctx: HttpContext): Promise<boolean> {
    const authHeader = ctx.headers.get("authorization");
    const token = authHeader?.match(/^Bearer +([^\s]+)$/i)?.[1];
    if (!token) return false;

    try {
      const { payload } = await jwtVerify(token, this.keySet, {
        requiredClaims: ["exp"],
        ...(this.issuer !== undefined ? { issuer: this.issuer } : {}),
        ...(this.audience !== undefined ? { audience: this.audience } : {}),
      });
      ctx.state.set("auth", payload);
      return true;
    } catch {
      return false;
    }
  }
}
