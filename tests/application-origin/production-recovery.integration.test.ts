import {
  mkdtempSync,
  writeFileSync,
  rmSync,
  cpSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { Client } from "pg";
import Redis from "ioredis";
import { GenericContainer, Wait } from "testcontainers";
import { expect, it } from "vitest";
import { withMigrationLock } from "../../../scripts/database-operations";
import { securityKeyPrefix } from "../../modules/database/redis/security-namespace";
import { ConfigService } from "../services/config.service";
import { RedisSessionRepository } from "../../modules/oidc/infrastructure/adapters/out/redis-session.repository";
import { RedisRefreshTokenRepository } from "../../modules/oidc/infrastructure/adapters/out/redis-refresh-token.repository";
import {
  RedisConsentRepository,
  RedisPendingConsentRepository,
} from "../../modules/oidc/infrastructure/adapters/out/redis-consent.repository";
import { CacheService } from "../../modules/database/redis/cache-service";
import { PrismaService } from "../../modules/database/prisma/prisma.service";

it("PROD-O5: real forward migration, roles, no seed, lock failure release and logical restore", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oidc-o5-"));
  const passwords = {
    BOOTSTRAP_PASSWORD: "b".repeat(40),
    MIGRATION_PASSWORD: "m".repeat(40),
    RUNTIME_PASSWORD: "r".repeat(40),
  };
  const pg = await new GenericContainer("postgres:17-alpine")
    .withEnvironment({
      POSTGRES_USER: "oidc_bootstrap",
      POSTGRES_PASSWORD: passwords.BOOTSTRAP_PASSWORD,
      POSTGRES_DB: "recovery",
    })
    .withExposedPorts(5432)
    .withWaitStrategy(
      Wait.forLogMessage("database system is ready to accept connections", 2),
    )
    .start();
  const target = `postgresql://${pg.getHost()}:${pg.getMappedPort(5432)}/recovery`;
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    MIGRATION_DATABASE_TARGET: target,
    MIGRATION_CONFIRM_TARGET: target,
  };
  delete env.DATABASE_URL;
  for (const [name, value] of Object.entries(passwords)) {
    const path = join(dir, name);
    writeFileSync(path, value);
    env[`${name}_FILE`] = path;
    delete env[name];
  }
  const run = (script: string) =>
    new Promise<number>((resolve, reject) => {
      const p = spawn("bun", ["--no-env-file", script], {
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      p.stdout.on("data", (d) => (output += d));
      p.stderr.on("data", (d) => (output += d));
      p.on("error", reject);
      p.on("close", (code) => {
        if (code) process.stderr.write(output);
        resolve(code ?? 1);
      });
    });
  const url = (user: string, password: string) =>
    target.replace("postgresql://", `postgresql://${user}:${password}@`);
  const owner = new Client({
    connectionString: url("oidc_migration", passwords.MIGRATION_PASSWORD),
  });
  const runtime = new Client({
    connectionString: url("oidc_runtime", passwords.RUNTIME_PASSWORD),
  });
  try {
    expect(await run("scripts/bootstrap-production.ts")).toBe(0);
    expect(await run("scripts/bootstrap-production.ts")).toBe(0);
    const initial = await run("scripts/migrate-production.ts");

    expect(initial).toBe(0);
    await owner.connect();
    await runtime.connect();
    const prisma = new PrismaService(
      true,
      url("oidc_runtime", passwords.RUNTIME_PASSWORD),
    );
    try {
      await prisma.start();
      await prisma.probe();
    } finally {
      await prisma.stop();
    }
    expect(
      (await runtime.query("SELECT count(*)::int AS n FROM human_profiles"))
        .rows[0].n,
    ).toBe(0);
    // Generate and apply a real forward Prisma edge in an isolated public fixture,
    // leaving the checkout contract/migrations untouched.
    await runtime.query(
      "INSERT INTO identities(id,kind,status,\"updatedAt\") VALUES ('o5-preserved','HUMAN','ACTIVE',now())",
    );
    const upgrade = join(dir, "upgrade");
    mkdirSync(upgrade);
    mkdirSync(join(upgrade, "scripts"));
    mkdirSync(join(upgrade, "prisma"));
    cpSync("prisma/migrations", join(upgrade, "prisma/migrations"), {
      recursive: true,
    });
    cpSync("prisma.config.ts", join(upgrade, "prisma.config.ts"));
    for (const name of ["database-operations.ts", "migrate-production.ts"])
      cpSync(join("scripts", name), join(upgrade, "scripts", name));
    symlinkSync(
      join(process.cwd(), "node_modules"),
      join(upgrade, "node_modules"),
      "dir",
    );
    writeFileSync(
      join(upgrade, "prisma/contract.prisma"),
      readFileSync("prisma/contract.prisma", "utf8").replace(
        "model Identity {",
        "model Identity {\n  labRecovery String?",
      ),
    );
    const fixtureCommand = (args: string[]) =>
      new Promise<number>((resolve, reject) => {
        const p = spawn("bun", ["--no-env-file", ...args], {
          cwd: upgrade,
          env,
          stdio: ["ignore", "pipe", "pipe"],
        });
        let output = "";
        p.stdout.on("data", (d) => (output += d));
        p.stderr.on("data", (d) => (output += d));
        p.on("error", reject);
        p.on("close", (code) => {
          if (code) process.stderr.write(output);
          resolve(code ?? 1);
        });
      });
    expect(
      await fixtureCommand([
        "node_modules/prisma/dist/prisma.js",
        "contract",
        "emit",
      ]),
    ).toBe(0);
    expect(
      await fixtureCommand([
        "node_modules/prisma/dist/prisma.js",
        "migration",
        "plan",
        "--name",
        "o5_lab_forward",
        "--from",
        JSON.parse(
          readFileSync(
            "prisma/migrations/app/20260927T0959_init_auth_schema/migration.json",
            "utf8",
          ),
        ).to,
      ]),
    ).toBe(0);
    expect(await fixtureCommand(["scripts/migrate-production.ts"])).toBe(0);
    await runtime.query(
      "UPDATE identities SET \"labRecovery\"='forward' WHERE id='o5-preserved'",
    );
    expect(
      (
        await runtime.query(
          "SELECT \"labRecovery\" FROM identities WHERE id='o5-preserved'",
        )
      ).rows,
    ).toEqual([{ labRecovery: "forward" }]);
    // The previous immutable image is now an incompatible downgrade.
    expect(await run("scripts/migrate-production.ts")).toBe(1);
    const upgradeRun = () => fixtureCommand(["scripts/migrate-production.ts"]);
    // Forward additive upgrade on a populated schema, including future default grants.
    await owner.query(
      "CREATE TABLE public.o5_upgrade (id bigserial PRIMARY KEY, value text NOT NULL)",
    );
    await runtime.query(
      "INSERT INTO public.o5_upgrade(value) VALUES ('preserved')",
    );
    await owner.query(
      "ALTER TABLE public.o5_upgrade ADD COLUMN forward_value text",
    );
    await runtime.query(
      "UPDATE public.o5_upgrade SET forward_value='upgraded'",
    );
    expect(
      (
        await runtime.query(
          "SELECT value, forward_value FROM public.o5_upgrade",
        )
      ).rows,
    ).toEqual([{ value: "preserved", forward_value: "upgraded" }]);
    for (const sql of [
      "CREATE TABLE forbidden(id int)",
      "CREATE SCHEMA forbidden",
      "CREATE ROLE forbidden",
      "ALTER TABLE public.o5_upgrade ADD COLUMN forbidden int",
      "TRUNCATE public.o5_upgrade",
      "CREATE DATABASE forbidden",
    ])
      await expect(runtime.query(sql)).rejects.toThrow();
    expect(await Promise.all([upgradeRun(), upgradeRun()])).toEqual([0, 0]);
    expect(await run("scripts/bootstrap-production.ts")).toBe(0);
    await expect(
      runtime.query("SELECT * FROM oidc_deployment_migrations"),
    ).rejects.toThrow();
    await owner.query(
      "INSERT INTO oidc_deployment_migrations VALUES ('zz_future', 'incompatible')",
    );
    expect(await run("scripts/migrate-production.ts")).toBe(1);
    await owner.query(
      "DELETE FROM oidc_deployment_migrations WHERE name='zz_future'",
    );
    await owner.query(
      "CREATE TABLE public.o5_lock_events(id bigserial PRIMARY KEY, value text)",
    );
    const worker = (name: string, delay: number, fail: boolean) =>
      new Promise<number>((resolve, reject) => {
        const child = spawn(
          "bun",
          ["--no-env-file", "src/core/__tests__/migration-lock-worker.ts"],
          {
            env: {
              ...env,
              WORKER_DATABASE_URL: url(
                "oidc_migration",
                passwords.MIGRATION_PASSWORD,
              ),
              WORKER_NAME: name,
              WORKER_DELAY: String(delay),
              WORKER_FAIL: String(fail),
            },
            stdio: "ignore",
          },
        );
        child.on("error", reject);
        child.on("close", (code) => resolve(code ?? 1));
      });
    const failingWorker = worker("first", 400, true);
    for (let i = 0; i < 100; i++) {
      if ((await owner.query("SELECT * FROM public.o5_lock_events")).rowCount)
        break;
      await new Promise((r) => setTimeout(r, 10));
    }
    const nextWorker = worker("second", 0, false);
    await new Promise((r) => setTimeout(r, 100));
    expect(
      (await owner.query("SELECT value FROM public.o5_lock_events ORDER BY id"))
        .rows,
    ).toEqual([{ value: "first" }]);
    expect(await failingWorker).toBe(1);
    expect(await nextWorker).toBe(0);
    expect(
      (await owner.query("SELECT value FROM public.o5_lock_events ORDER BY id"))
        .rows,
    ).toEqual([{ value: "first" }, { value: "second" }]);
    const events: string[] = [];
    const first = withMigrationLock(
      url("oidc_migration", passwords.MIGRATION_PASSWORD),
      async () => {
        events.push("first");
        await new Promise((r) => setTimeout(r, 250));
        events.push("release");
        throw new Error("synthetic failure");
      },
    );
    await new Promise((r) => setTimeout(r, 100));
    const second = withMigrationLock(
      url("oidc_migration", passwords.MIGRATION_PASSWORD),
      async () => {
        events.push("second");
      },
    );
    await expect(first).rejects.toThrow("synthetic failure");
    await second;
    expect(events).toEqual(["first", "release", "second"]);
    const started = performance.now();
    const dump = await pg.exec([
      "sh",
      "-c",
      "pg_dump -U oidc_bootstrap -d recovery -Fc -f /tmp/lab.dump && createdb -U oidc_bootstrap restored && pg_restore -U oidc_bootstrap -d restored /tmp/lab.dump",
    ]);
    expect(dump.exitCode).toBe(0);
    const restored = new Client({
      connectionString: url("oidc_runtime", passwords.RUNTIME_PASSWORD).replace(
        "/recovery",
        "/restored",
      ),
    });
    await restored.connect();
    try {
      expect(
        (
          await restored.query(
            "SELECT \"labRecovery\" FROM identities WHERE id='o5-preserved'",
          )
        ).rows,
      ).toEqual([{ labRecovery: "forward" }]);
      expect(
        (
          await restored.query(
            "SELECT value, forward_value FROM public.o5_upgrade",
          )
        ).rows,
      ).toEqual([{ value: "preserved", forward_value: "upgraded" }]);
    } finally {
      await restored.end();
    }
    process.stdout.write(
      `LAB logical PostgreSQL dump + restore + verification: ${Math.round(performance.now() - started)}ms (not SLA)\n`,
    );
    await runtime.query("DELETE FROM public.o5_upgrade");
  } finally {
    await runtime.end();
    await owner.end();
    await pg.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("PROD-O5: restored Redis snapshot cannot resurrect security keys after external epoch rotation", async () => {
  const container = await new GenericContainer("redis:7-alpine")
    .withExposedPorts(6379)
    .withWaitStrategy(Wait.forLogMessage("Ready to accept connections"))
    .start();
  const prefix = (epoch: string) =>
    securityKeyPrefix(
      new ConfigService({
        NODE_ENV: "production",
        OIDC_SECURITY_EPOCH: epoch.repeat(40),
      }),
    );
  const raw = new Redis(container.getMappedPort(6379), container.getHost());
  const old = new Redis(container.getMappedPort(6379), container.getHost(), {
    keyPrefix: prefix("a"),
  });
  const fresh = new Redis(container.getMappedPort(6379), container.getHost(), {
    keyPrefix: prefix("b"),
  });
  try {
    const sessionOld = new RedisSessionRepository(async () => old, 300);
    const sessionNew = new RedisSessionRepository(async () => fresh, 300);
    const refreshOld = new RedisRefreshTokenRepository(async () => old, 300);
    const refreshNew = new RedisRefreshTokenRepository(async () => fresh, 300);
    const consentOld = new RedisConsentRepository(async () => old);
    const consentNew = new RedisConsentRepository(async () => fresh);
    const pendingOld = new RedisPendingConsentRepository(async () => old);
    const pendingNew = new RedisPendingConsentRepository(async () => fresh);
    const cacheOld = new CacheService(old);
    const cacheNew = new CacheService(fresh);
    const now = Math.floor(Date.now() / 1000);
    const session = await sessionOld.create("user", now);
    await consentOld.grant("user", "client", ["openid", "offline_access"]);
    const token = await refreshOld.create({
      userId: "user",
      clientId: "client",
      authTime: now,
      scope: "openid offline_access",
      originalScope: "openid offline_access",
    });
    const grant = {
      userId: "user",
      clientId: "client",
      authTime: now,
      scope: "openid offline_access",
      responseType: "code" as const,
      nonce: "nonce",
      redirectUri: "https://rp.example/callback",
      codeChallenge: "c".repeat(43),
      codeChallengeMethod: "S256" as const,
    };
    const pendingData = {
      ...grant,
      csrfToken: "c".repeat(43),
      sessionId: session.id,
      expiresAt: now + 300,
      forceConsent: false,
    };
    const reference = await pendingOld.create(pendingData);
    await cacheOld.set(
      "oidc:authorization-code:consumed",
      JSON.stringify(grant),
      300,
    );
    await cacheOld.set("oidc:transaction:consumed", "preauth-bound", 300);
    const securitySnapshot: [string, Buffer, number][] = [];
    // Enumeration is test-only on an isolated synthetic Redis, never runtime.
    for (const key of await raw.keys(prefix("a") + "*"))
      securitySnapshot.push([
        key,
        (await raw.dumpBuffer(key))!,
        Math.max(1, await raw.pttl(key)),
      ]);
    await sessionOld.revoke(session.id);
    await consentOld.revoke("user", "client");
    await refreshOld.revokeOwned(token, "client");
    expect(await pendingOld.consume(reference, pendingData)).toBe(true);
    await cacheOld.getdel("oidc:authorization-code:consumed");
    await cacheOld.getdel("oidc:transaction:consumed");
    const changedKeys = await raw.keys(prefix("a") + "*");
    if (changedKeys.length) await raw.del(...changedKeys); // Offline synthetic full-snapshot restore.
    for (const [key, dump, ttl] of securitySnapshot)
      await raw.restore(key, ttl, dump, "REPLACE");
    expect(await sessionOld.get(session.id)).not.toBeNull();
    expect(await refreshOld.inspect(token, "client")).not.toBeNull();
    expect(await sessionNew.get(session.id)).toBeNull();
    expect(await refreshNew.inspect(token, "client")).toBeNull();
    expect(await consentNew.get("user", "client")).toEqual([]);
    expect(await pendingNew.get(reference)).toBeNull();
    expect(await pendingNew.consume(reference, pendingData)).toBe(false);
    expect(
      await cacheNew.getdel("oidc:authorization-code:consumed"),
    ).toBeNull();
    expect(await cacheNew.get("oidc:transaction:consumed")).toBeNull();
    const newSession = await sessionNew.create("user", now);
    expect(await sessionNew.get(newSession.id)).not.toBeNull();
    await consentNew.grant("user", "client", ["openid", "offline_access"]);
    const newToken = await refreshNew.create({
      userId: "user",
      clientId: "client",
      authTime: now,
      scope: "openid offline_access",
      originalScope: "openid offline_access",
    });
    const newSnapshot = (await refreshNew.inspect(newToken, "client"))!;
    const successor = await refreshNew.rotate(
      newToken,
      newSnapshot,
      "openid offline_access",
    );
    expect(successor).not.toBeNull();
    expect(await refreshNew.inspect(newToken, "client")).toBeNull();
    expect(await refreshNew.inspect(successor!, "client")).toBeNull(); // Replay revokes the new family.
    const newReference = await pendingNew.create({
      ...pendingData,
      sessionId: newSession.id,
    });
    expect(
      await pendingNew.consume(newReference, {
        ...pendingData,
        sessionId: newSession.id,
      }),
    ).toBe(true);
    const keys = [
      "oidc:session:hash",
      "oidc:authorization-code:hash",
      "oidc:transaction:hash",
      "oidc:pending-consent:hash",
      "oidc:v2:{refresh}:consent:hash",
      "oidc:v2:{refresh}:generation:hash",
      "oidc:v2:{refresh}:family:hash",
      "oidc:login-rate:hash",
    ];
    const snapshot: [string, Buffer][] = [];
    for (const key of keys) {
      await old.set(key, "live", "EX", 300);
      snapshot.push([
        prefix("a") + key,
        (await raw.dumpBuffer(prefix("a") + key))!,
      ]);
      await old.del(key);
    }
    for (const [key, dump] of snapshot)
      await raw.restore(key, 300000, dump, "REPLACE");
    for (const key of keys) {
      expect(await old.get(key)).toBe("live");
      expect(await fresh.get(key)).toBeNull();
      expect(await fresh.get(prefix("a") + key)).toBeNull();
    }
    // ioredis prefixes KEYS in EVAL too, not only direct get/set operations.
    expect(
      await fresh.eval("return redis.call('GET',KEYS[1])", 1, keys[0]!),
    ).toBeNull();
    await fresh.eval(
      "redis.call('SET',KEYS[1],ARGV[1]); return redis.call('GET',KEYS[1])",
      1,
      keys[0]!,
      "new",
    );
    expect(await fresh.get(keys[0]!)).toBe("new");
    await fresh.eval(
      "redis.call('HSET',KEYS[1],'state','active'); redis.call('SET',KEYS[2],'new'); return 1",
      2,
      "oidc:v2:{refresh}:family:new",
      "oidc:v2:{refresh}:generation:new",
    );
    expect(await fresh.hget("oidc:v2:{refresh}:family:new", "state")).toBe(
      "active",
    );
  } finally {
    old.disconnect();
    fresh.disconnect();
    raw.disconnect();
    await container.stop();
  }
});
