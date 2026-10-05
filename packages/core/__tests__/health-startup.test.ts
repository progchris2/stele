import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Container } from "../DI/container";
import { HealthModule } from "../modules/health-module";
import { CompositeApplicationModule } from "../modules/composite-application-module";
import { SigningKeyService } from "@/modules/oidc/infrastructure/services/signing-key.service";
import type { SigningAlgorithm } from "@/modules/oidc/infrastructure/services/signing-key-config";

describe("production signing startup", () => {
  it("rejects missing, unreadable, malformed, unsupported and mismatched keys before listen; rolls back", async () => {
    const dir = await mkdtemp(join(tmpdir(), "oidc-o4-keys-"));
    try {
      const path = join(dir, "key.pem");
      await writeFile(path, "malformed");
      for (const [keyPath, signingAlg] of [
        ["", "RS256"],
        [join(dir, "missing"), "RS256"],
        [dir, "RS256"],
        [path, "RS256"],
        [path, "HS256"],
      ]) {
        const container = new Container();
        container.register(
          "signingKeyService",
          () =>
            new SigningKeyService({
              keyPath: keyPath!,
              kid: "test",
              signingAlg: signingAlg as SigningAlgorithm,
              retiredKeys: [],
            }),
        );
        const stop = vi.fn(async () => {});
        const composite = new CompositeApplicationModule([
          {
            name: "owned",
            getRouteHandlers: async () => ({}),
            getResources: () => [
              { name: "owned", start: async () => {}, stop },
            ],
          },
          new HealthModule(container, true),
        ]);
        await expect(composite.start()).rejects.toThrow(
          "Signing startup validation failed",
        );
        expect(stop).toHaveBeenCalledOnce();
      }
      const { privateKey } = generateKeyPairSync("rsa", {
        modulusLength: 2048,
      });
      await writeFile(
        path,
        privateKey.export({ type: "pkcs8", format: "pem" }),
      );
      const container = new Container();
      container.register(
        "signingKeyService",
        () =>
          new SigningKeyService({
            keyPath: path,
            kid: "wrong",
            signingAlg: "ES256",
            retiredKeys: [],
          }),
      );
      await expect(
        new HealthModule(container, true).getResources()[0]!.start(),
      ).rejects.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.each(["RS256", "ES256"] as const)(
    "validates actual %s signing on the shared singleton",
    async (alg) => {
      const dir = await mkdtemp(join(tmpdir(), "oidc-o4-keys-"));
      try {
        const path = join(dir, "key.pem");
        const pair =
          alg === "RS256"
            ? generateKeyPairSync("rsa", { modulusLength: 2048 })
            : generateKeyPairSync("ec", { namedCurve: "prime256v1" });
        await writeFile(
          path,
          pair.privateKey.export({ type: "pkcs8", format: "pem" }),
        );
        const service = new SigningKeyService({
          keyPath: path,
          kid: "test",
          signingAlg: alg,
          retiredKeys: [],
        });
        const snapshot = vi.spyOn(service, "snapshot");
        const container = new Container();
        container.register("signingKeyService", () => service);
        await new HealthModule(container, true).getResources()[0]!.start();
        expect(snapshot).toHaveBeenCalledOnce();
        await rm(path);
        expect(
          (
            await (
              await container.resolve<SigningKeyService>("signingKeyService")
            ).snapshot()
          ).alg,
        ).toBe(alg);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  it("preserves explicit development lazy loading", async () => {
    const container = new Container();
    const resolve = vi.spyOn(container, "resolve");
    await new HealthModule(container, false).getResources()[0]!.start();
    expect(resolve).not.toHaveBeenCalled();
  });
});
