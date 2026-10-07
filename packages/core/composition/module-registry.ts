import { Container } from "../DI/container";
import { ApplicationModule } from "../modules/application-module";
import { ConfigService } from "../services/config.service";


export type ModuleFactoryContext = Readonly<{
  configService: ConfigService;
  container: Container;
}>;

type ApplicationModuleFactory = Readonly<{
  create: (context: ModuleFactoryContext) => ApplicationModule;
  isEnabled?: (context: ModuleFactoryContext) => boolean;
}>;

const defaultModuleFactories: readonly ApplicationModuleFactory[] = [];

export function createDefaultModules(
  context: ModuleFactoryContext,
): ApplicationModule[] {
  return defaultModuleFactories.flatMap(({ create, isEnabled }) =>
    (isEnabled?.(context) ?? true) ? [create(context)] : [],
  );
}

export function resolveRouteFilePaths(configService: ConfigService): string[] {
  return configService.getList("ROUTES_FILE", [
    "src/conf/routes/routes.yml",
  ]);
}
