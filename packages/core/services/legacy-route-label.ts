const routes = new Map([
  ["/login", "login"],
  ["/register", "register"],
  ["/oauth2/login", "oidc_login"],
  ["/oauth2/authorize", "authorize"],
  ["/oauth2/consent", "consent"],
  ["/oauth2/token", "token"],
  ["/oauth2/revoke", "revoke"],
  ["/oauth2/logout", "logout"],
  ["/oauth2/consent/withdraw", "withdraw"],
  ["/health/live", "live"],
  ["/health/ready", "ready"],
  ["/.well-known/openid-configuration", "discovery"],
  ["/.well-known/jwks.json", "jwks"],
]);
export const legacyLabels = [...routes.values()];

/** @deprecated The Kernel now records registered router patterns. */
export function routeLabel(url: string): string {
  return routes.get(new URL(url).pathname) ?? "other";
}
