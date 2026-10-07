import type { ContainerOptions } from "../../DI/container";
import type { ApplicationModule } from "../../modules/application-module";
import type { CompositeApplicationModule } from "../../modules/composite-application-module";
import type { LifecycleResource } from "../../resources/lifecycle";
import type { KernelOptions } from "../../kernel";
import type { ConfigService } from "../../services/config.service";
import type { Logger } from "../../services/logger";

export interface Application {
  start(): Promise<void>;
  stop(): Promise<void>;
}

export interface ApplicationServer {
  start(): Promise<void>;
  stop(): Promise<void>;
  hasPendingWork?(): boolean;
}

export type ApplicationCompositionOptions = Readonly<{
  /** Total startup wait budget; expiry does not cancel acquisition or rollback. */
  startupTimeoutMs?: number;
  containerOptions?: ContainerOptions;
  configService?: ConfigService;
  logger?: Logger;
  metricsResources?: readonly LifecycleResource[];
  additionalModules?: readonly ApplicationModule[];
  serverFactory?: (options: KernelOptions) => ApplicationServer;
}>;

export type ApplicationCompositionServices = {
  configService: ConfigService;
  logger: Logger;
  applicationModules: CompositeApplicationModule;
  application: Application;
};
