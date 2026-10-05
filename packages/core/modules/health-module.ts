import type { Container } from "@stele/DI/container";
import type { ApplicationModule } from "./application-module";
import type { PrismaService } from "@/modules/database/prisma/prisma.service";
import type { CacheService } from "@/modules/database/redis/cache-service";
import type { SigningKeyService } from "@/modules/oidc/infrastructure/services/signing-key.service";
import { BoundedProbe, Readiness } from "@stele/services/readiness";

export class HealthModule implements ApplicationModule {
  readonly name = "health";
  private readiness?: Readiness;

  constructor(
    private readonly container: Container,
    private readonly production: boolean,
  ) {}

  getResources() {
    return [
      {
        name: "production-signing-validation",
        start: async () => {
          if (!this.production) return;
          const keys =
            await this.container.resolve<SigningKeyService>(
              "signingKeyService",
            );
          if (!(await new BoundedProbe(() => keys.snapshot(), 2000).check())) {
            throw new Error("Signing startup validation failed");
          }
        },
        stop: async () => {},
      },
    ];
  }

  async getRouteHandlers() {
    const db = await this.container.resolve<PrismaService>("prismaService");
    const redis = await this.container.resolve<CacheService>("cacheService");
    const keys =
      await this.container.resolve<SigningKeyService>("signingKeyService");
    this.readiness ??= new Readiness([
      () => db.probe(),
      () => redis.probe(),
      () => keys.snapshot(),
    ]);
    return {
      "health.live": this.readiness.live,
      "health.ready": this.readiness.ready,
    };
  }
}
