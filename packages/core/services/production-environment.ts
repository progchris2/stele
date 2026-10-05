import { accessSync, constants, readFileSync } from "node:fs";
import type { ConfigSource } from "./config.service";

/** File injection for the standalone deployment; no secret values in errors. */
export function prepareProductionEnvironment(env: ConfigSource = process.env) {
  for (const key of [
    "REDIS_PASSWORD",
    "POSTGRES_PASSWORD",
    "OIDC_SECURITY_EPOCH",
  ] as const) {
    const path = env[`${key}_FILE`];
    if (!path) continue;
    if (env[key]) throw new Error(`Conflicting ${key} configuration`);
    let value: string;
    try {
      value = readFileSync(path, "utf8").replace(/\r?\n$/, "");
    } catch {
      throw new Error(`Cannot read ${key}_FILE`);
    }
    if (!/^[A-Za-z0-9_-]+$/.test(value))
      throw new Error(`${key}_FILE must contain nonempty base64url text`);
    env[key] = value;
  }
  if (
    env.NODE_ENV === "production" &&
    !/^[A-Za-z0-9_-]{32,128}$/.test(env.OIDC_SECURITY_EPOCH ?? "")
  )
    throw new Error("Missing or invalid production OIDC_SECURITY_EPOCH");
  if (!env.PUBLIC_HOST) return;
  if (env.NODE_ENV !== "production")
    throw new Error("NODE_ENV must be production");
  const host = env.PUBLIC_HOST;
  if (
    host.length > 253 ||
    !host.includes(".") ||
    !host
      .split(".")
      .every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
    /^\d+(?:\.\d+){3}$/.test(host)
  )
    throw new Error(
      "PUBLIC_HOST must be a lowercase DNS hostname without scheme, port or path",
    );
  const issuer = `https://${host}`;
  if (env.OIDC_ISSUER && env.OIDC_ISSUER !== issuer)
    throw new Error("OIDC_ISSUER must match PUBLIC_HOST over HTTPS");
  env.OIDC_ISSUER = issuer;
  for (const key of [
    "POSTGRES_USER",
    "POSTGRES_DB",
    "POSTGRES_PASSWORD",
    "REDIS_PASSWORD",
    "OIDC_SIGNING_KEY_PATH",
    "OIDC_SIGNING_KEY_KID",
    "OIDC_SIGNING_KEY_ALG",
  ]) {
    if (!env[key]) throw new Error(`Missing production configuration ${key}`);
  }
  if (!["RS256", "ES256"].includes(env.OIDC_SIGNING_KEY_ALG!))
    throw new Error("Unsupported production signing algorithm");
  try {
    accessSync(env.OIDC_SIGNING_KEY_PATH!, constants.R_OK);
  } catch {
    throw new Error("Production signing key must be readable");
  }
  if (env.DATABASE_URL)
    throw new Error("Standalone deployment derives DATABASE_URL");
  env.DATABASE_URL = `postgresql://${encodeURIComponent(env.POSTGRES_USER!)}:${encodeURIComponent(env.POSTGRES_PASSWORD!)}@postgres:5432/${encodeURIComponent(env.POSTGRES_DB!)}`;
}
