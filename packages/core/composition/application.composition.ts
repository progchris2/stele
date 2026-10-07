
import type { Logger } from "../services/logger";
import type {
  Application,
  ApplicationCompositionOptions,
  ApplicationServer,
} from "./types";
import { ConfigService } from "../services/config.service";
import { CompositeApplicationModule } from "../modules/composite-application-module";
import { Container } from "../DI/container";
import { createLogger } from "../services/logger";
import { createDefaultModules, resolveRouteFilePaths } from "./module-registry";
import { Kernel, KernelOptions } from "../kernel";
import { markStartupFailure, StartupPhase } from "../services/startup-diagnostic";

export type CompositionServices = {
  configService: ConfigService;
  logger: Logger;
  applicationModules: CompositeApplicationModule;
  application: Application;
};

export function createApplicationComposition(
  options: ApplicationCompositionOptions = {},
): Container {
  const container = new Container();
  const services = container.forServices<CompositionServices>();

  services.register(
    "configService",
    () => options.configService ?? new ConfigService(),
  );
  services.register("logger", async (current) => {
    if (options.logger) return options.logger;
    return createLogger(await current.resolve("configService"));
  });
  services.register("applicationModules", async (current) => {
    const configService = await current.resolve("configService");

    return new CompositeApplicationModule([
      ...createDefaultModules({ configService, container }),
      ...(options.additionalModules ?? []),
    ]);
  });
  services.register("application", async (current) => {
    const [modules, configService, logger] = await Promise.all([
      current.resolve("applicationModules"),
      current.resolve("configService"),
      current.resolve("logger"),
    ]);

    return new RuntimeApplication(
      modules,
      configService,
      logger,
      options.serverFactory ?? ((serverOptions) => new Kernel(serverOptions)),
    );
  });

  return container;
}

class RuntimeApplication implements Application {
  private kernel?: ApplicationServer | undefined;

  constructor(
    private readonly modules: CompositeApplicationModule,
    private readonly configService: ConfigService,
    private readonly logger: Logger,
    private readonly serverFactory: (
      options: KernelOptions,
    ) => ApplicationServer,
  ) {}

  async start(): Promise<void> {
    if (this.kernel) return;

    await this.modules.start();
    let phase: StartupPhase = "routes";
    try {
      const routeHandlers = await this.modules.getRouteHandlers();
      phase = "kernel";
      this.kernel = this.serverFactory({
        routesFilePaths: resolveRouteFilePaths(this.configService),
        routeHandlers,
        configService: this.configService,
        logger: this.logger,
      });
      await this.kernel.start();
    } catch (error) {
      markStartupFailure(error, phase);
      const rollbackErrors: unknown[] = [];

      try {
        await this.kernel?.stop();
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      } finally {
        this.kernel = undefined;
      }

      try {
        await this.modules.stop();
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }

      if (rollbackErrors.length > 0) {
        const failure = new AggregateError(
          rollbackErrors,
          "Failed to start and roll back the application",
          { cause: error },
        );
        markStartupFailure(failure, phase, error);
        throw failure;
      }
      throw error;
    }
  }

  async stop(): Promise<void> {
    const errors: unknown[] = [];
    try {
      await this.kernel?.stop();
    } catch (error) {
      errors.push(error);
    } finally {
      this.kernel = undefined;
    }

    try {
      await this.modules.stop();
    } catch (error) {
      errors.push(error);
    }

    if (errors.length > 0) {
      throw new AggregateError(errors, "Failed to stop the application");
    }
  }
}
