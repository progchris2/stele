
import type { Logger } from "../services/logger";
import type {
  Application,
  ApplicationCompositionOptions,
  ApplicationServer,
} from "./types";
import { ConfigService } from "../services/config.service";
import { CompositeApplicationModule } from "../modules/composite-application-module";
import { Container } from "../DI/container";
import { withApplicationAdmission } from "../DI/application-container";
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
  if (options.startupTimeoutMs !== undefined &&
      (!Number.isInteger(options.startupTimeoutMs) || options.startupTimeoutMs <= 0 ||
       options.startupTimeoutMs > 2_147_483_647)) {
    throw new RangeError("startupTimeoutMs must be a positive integer no greater than 2147483647");
  }
  const admission = { ready: false };
  const container = new Container(options.containerOptions);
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
    ].map((module) => ({
      name: module.name,
      getResources: () => module.getResources(),
      getRouteHandlers: async () => withApplicationAdmission(
        await module.getRouteHandlers(), () => admission.ready,
      ),
    })));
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
      () => container.dispose(),
      () => container.pendingDisposal !== undefined,
      options.startupTimeoutMs,
      admission,
    );
  });

  return container;
}

export class StartupTimeoutError extends Error {
  constructor(readonly timeoutMs: number) {
    super(`Application startup deadline exceeded (${timeoutMs}ms)`);
    this.name = "StartupTimeoutError";
  }
}

class RuntimeApplication implements Application {
  private startupQuarantined = false;
  private pendingStartup: Promise<void> | undefined;
  private lateStartupErrors: unknown[] = [];
  private kernel?: ApplicationServer | undefined;
  private shutdownBlocked = false;
  private moduleCleanupBlocked = false;
  private serviceCleanupBlocked = false;
  private startOperation: Promise<void> | undefined;
  private stopOperation: Promise<void> | undefined;

  constructor(
    private readonly modules: CompositeApplicationModule,
    private readonly configService: ConfigService,
    private readonly logger: Logger,
    private readonly serverFactory: (
      options: KernelOptions,
    ) => ApplicationServer,
    private readonly disposeServices: () => Promise<void>,
    private readonly hasPendingServiceCleanup: () => boolean,
    private readonly startupTimeoutMs: number | undefined,
    private readonly admission: { ready: boolean },
  ) {}

  start(): Promise<void> {
    if (this.stopOperation) return this.stopOperation.then(() => this.start());
    if (this.startOperation) return this.startOperation;
    if (this.startupQuarantined) {
      return Promise.reject(new Error("Cannot start until the previous startup stop retry succeeds"));
    }
    if (this.shutdownBlocked) {
      return Promise.reject(new Error("Cannot start until the previous server stop succeeds"));
    }
    if (this.moduleCleanupBlocked) {
      return Promise.reject(new Error("Cannot start until the previous module cleanup stop succeeds"));
    }
    if (this.serviceCleanupBlocked) {
      return Promise.reject(new Error("Cannot start until the previous service cleanup stop is finalized"));
    }
    if (this.kernel) return Promise.resolve();
    this.admission.ready = false;
    const budget = this.startupTimeoutMs;
    const deadline = budget === undefined ? undefined : Date.now() + budget;
    const timeout = budget === undefined ? undefined : new StartupTimeoutError(budget);
    let expired = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      if (deadline !== undefined && (expired || Date.now() >= deadline)) {
        expired = true;
        throw timeout;
      }
    };
    // The public deadline must not release dependencies underneath acquisition/rollback.
    const actual = Promise.resolve().then(() => this.startInternal(check));
    this.pendingStartup = actual;
    void actual.then(
      () => { this.pendingStartup = undefined; },
      (error: unknown) => {
        this.pendingStartup = undefined;
        if (this.startupQuarantined && error !== timeout) this.lateStartupErrors.push(error);
      },
    );
    const bounded = budget === undefined ? actual : Promise.race([
      actual,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          expired = true;
          this.startupQuarantined = true;
          reject(timeout);
        }, budget);
      }),
    ]);
    const operation = bounded.catch((error: unknown) => {
      if (expired) this.startupQuarantined = true;
      throw error;
    }).finally(() => {
      clearTimeout(timer);
      this.startOperation = undefined;
    });
    this.startOperation = operation;
    return operation;
  }

  private async startInternal(check: () => void): Promise<void> {
    let phase: StartupPhase = "resources";
    try {
      check();
      await this.modules.start(check);
      phase = "routes";
      check();
      const routeHandlers = await this.modules.getRouteHandlers(check);
      phase = "kernel";
      check();
      this.kernel = this.serverFactory({
        routesFilePaths: resolveRouteFilePaths(this.configService),
        routeHandlers,
        configService: this.configService,
        logger: this.logger,
      });
      check();
      await this.kernel.start();
      check();
      // A stop queued during startup owns withdrawal until shutdown completes.
      this.admission.ready = !this.stopOperation;
    } catch (error) {
      this.admission.ready = false;
      markStartupFailure(error, phase);
      const rollbackErrors: unknown[] = [];

      try {
        await this.stopKernel();
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }

      if (this.shutdownBlocked) {
        const failure = new AggregateError(
          rollbackErrors,
          "Failed to start and roll back the application",
          { cause: error },
        );
        markStartupFailure(failure, phase, error);
        throw failure;
      }

      try {
        await this.modules.stop();
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }

      this.moduleCleanupBlocked = this.modules.hasPendingCleanup();
      if (!this.moduleCleanupBlocked) {
        try {
          await this.finalizeServices();
        } catch (rollbackError) {
          rollbackErrors.push(rollbackError);
        }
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

  stop(): Promise<void> {
    this.admission.ready = false;
    if (this.stopOperation) return this.stopOperation;
    const starting = this.startOperation;
    const operation = Promise.resolve().then(async () => {
      await starting?.catch(() => undefined);
      if (this.startupQuarantined && this.pendingStartup) {
        throw new Error("Cannot complete shutdown while previous startup or rollback is still active");
      }
      if (!this.startupQuarantined) {
        await this.stopInternal();
        return;
      }
      // Report late failures once; only a successful explicit retry lifts quarantine.
      const errors = this.lateStartupErrors.splice(0);
      try {
        await this.stopInternal();
      } catch (error) {
        errors.push(error);
      }
      if (errors.length > 0) throw new AggregateError(errors, "Failed to stop the application");
      this.startupQuarantined = false;
    }).finally(() => {
      this.stopOperation = undefined;
    });
    this.stopOperation = operation;
    return operation;
  }

  private async stopKernel(): Promise<void> {
    try {
      await this.kernel?.stop();
    } catch (error) {
      // Only explicit quiescence permits releasing dependencies after a failed stop.
      this.shutdownBlocked = this.kernel?.hasPendingWork?.() !== false;
      if (!this.shutdownBlocked) this.kernel = undefined;
      throw error;
    }
    this.kernel = undefined;
    this.shutdownBlocked = false;
  }

  private async finalizeServices(): Promise<void> {
    try {
      await this.disposeServices();
    } finally {
      // A bounded wait is not cleanup completion; dispose retry releases ownership.
      this.serviceCleanupBlocked = this.hasPendingServiceCleanup();
    }
  }

  private async stopInternal(): Promise<void> {
    const errors: unknown[] = [];
    try {
      await this.stopKernel();
    } catch (error) {
      errors.push(error);
    }

    if (this.shutdownBlocked) {
      throw new AggregateError(errors, "Failed to stop the application");
    }

    try {
      await this.modules.stop();
    } catch (error) {
      errors.push(error);
    }

    this.moduleCleanupBlocked = this.modules.hasPendingCleanup();
    if (this.moduleCleanupBlocked) {
      throw new AggregateError(errors, "Failed to stop the application");
    }

    try {
      await this.finalizeServices();
    } catch (error) {
      errors.push(error);
    }

    if (errors.length > 0) {
      throw new AggregateError(errors, "Failed to stop the application");
    }
  }
}
