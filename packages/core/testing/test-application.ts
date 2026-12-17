import {
  createApplicationContainer,
  type ApplicationContainerOptions,
  type ApplicationServices,
} from "../DI/application-container";
import type { Container } from "../DI/container";
import type { ApplicationModule } from "../modules/application-module";
import { CompositeApplicationModule } from "../modules/composite-application-module";
import type { Handler, Route } from "../router/definitions";
import { Router } from "../router/router";
import type { KernelApp } from "../kernel";

export type TestApplicationOptions = ApplicationContainerOptions &
  Readonly<{
    routes?: readonly Route[];
    routesFilePaths?: string[];
    routeHandlers?: Record<string, Handler>;
    modules?: readonly ApplicationModule[];
    configureContainer?: (
      container: Container,
    ) => void | Promise<void>;
  }>;

export type TestApplication = Readonly<{
  container: Container;
  fetch(request: Request): Promise<Response>;
  close(): Promise<void>;
}>;

class InMemoryTestApplication implements TestApplication {
  private closeOperation: Promise<void> | undefined;
  private closed = false;

  constructor(
    readonly container: Container,
    private readonly app: KernelApp,
    private readonly applicationModule: CompositeApplicationModule,
  ) {}

  fetch(request: Request): Promise<Response> {
    if (this.closed) {
      return Promise.reject(new Error("Test application is closed"));
    }
    return this.app.fetch(request);
  }

  close(): Promise<void> {
    if (this.closeOperation) {
      return this.closeOperation;
    }
    if (this.closed) {
      return Promise.resolve();
    }

    this.closed = true;
    const operation = cleanUpTestApplication(
      this.applicationModule,
      this.container,
    );
    this.closeOperation = operation;
    const clear = () => {
      if (this.closeOperation === operation) {
        this.closeOperation = undefined;
      }
    };
    void operation.then(clear, clear);
    return operation;
  }
}

export async function createTestApplication(
  options: TestApplicationOptions = {},
): Promise<TestApplication> {
  const applicationModule = new CompositeApplicationModule(
    options.modules ?? [],
  );
  const moduleHandlers = await applicationModule.getRouteHandlers();
  const routeHandlers = mergeRouteHandlers(
    moduleHandlers,
    options.routeHandlers ?? {},
  );
  const container = createApplicationContainer(
    options.routesFilePaths,
    routeHandlers,
    {
      ...(options.configService
        ? { configService: options.configService }
        : {}),
      ...(options.logger ? { logger: options.logger } : {}),
      ...(options.httpSecurityPolicy ? { httpSecurityPolicy: options.httpSecurityPolicy } : {}),
      ...(options.httpSecurityPolicyOptions ? { httpSecurityPolicyOptions: options.httpSecurityPolicyOptions } : {}),
      problemDetails: options.problemDetails ?? false,
      ...(options.isReady ? { isReady: options.isReady } : {}),
    },
  );

  try {
    const routes = options.routes;
    if (routes) {
      container.register<ApplicationServices["router"]>(
        "router",
        () => new Router([...routes]),
      );
    }
    await options.configureContainer?.(container);
    await applicationModule.start();
    const app = await container.resolve<KernelApp>("app");
    return new InMemoryTestApplication(container, app, applicationModule);
  } catch (error) {
    try {
      await cleanUpTestApplication(applicationModule, container);
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "Failed to create and clean up test application",
        { cause: error },
      );
    }
    throw error;
  }
}

async function cleanUpTestApplication(
  applicationModule: CompositeApplicationModule,
  container: Container,
): Promise<void> {
  const errors: unknown[] = [];
  try {
    await applicationModule.stop();
  } catch (error) {
    errors.push(error);
  }
  // There is no process supervisor to retry a test or failed fixture startup.
  // Never release its DI dependencies while a resource is still using them.
  const pending = applicationModule.cleanupCompletion;
  if (pending) {
    await pending;
    try {
      await applicationModule.stop();
    } catch (error) {
      errors.push(error);
    }
  }
  try {
    await container.dispose();
  } catch (error) {
    errors.push(error);
  }
  if (errors.length === 1) {
    throw errors[0];
  }
  if (errors.length > 1) {
    throw new AggregateError(errors, "Failed to clean up test application", {
      cause: errors[0],
    });
  }
}

export async function withTestApplication<T>(
  options: TestApplicationOptions,
  run: (application: TestApplication) => T | Promise<T>,
): Promise<T> {
  const application = await createTestApplication(options);
  let result: T;
  try {
    result = await run(application);
  } catch (error) {
    try {
      await application.close();
    } catch (closeError) {
      throw new AggregateError(
        [error, closeError],
        "Test application callback and cleanup failed",
        { cause: error },
      );
    }
    throw error;
  }

  await application.close();
  return result;
}

function mergeRouteHandlers(
  moduleHandlers: Record<string, Handler>,
  explicitHandlers: Record<string, Handler>,
): Record<string, Handler> {
  const duplicate = Object.keys(explicitHandlers).find(
    (key) => moduleHandlers[key] !== undefined,
  );
  if (duplicate) {
    throw new Error(`Duplicate route handler key "${duplicate}"`);
  }
  return { ...moduleHandlers, ...explicitHandlers };
}
