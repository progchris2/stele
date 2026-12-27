import {
  from,
  Source,
  type Names,
  type Project,
} from "stele-migrations/project";
import { component, type Kind } from "./templates";

const application = "src/Application.ts";
const providers = "src/bootstrap/providers.ts";
const tokens = "src/bootstrap/tokens.ts";
type Component = ReturnType<typeof component>;

function registerModule(project: Project, item: Component) {
  new Source(project, application).classList(
    "Application",
    "modules",
    item.className,
    {
      [item.className]: from(application, item.file),
    },
  );
}

function registerPort(project: Project, n: Names, port: Component) {
  if (project.read(tokens) === undefined) project.create(tokens, "");
  new Source(project, tokens).token(
    n.token,
    port.className,
    from(tokens, port.file),
  );
}

// Never activate an unused driver (including when HTTP tests select memory).
function registerRepository(project: Project, n: Names, item: Component) {
  const token = n.token + "_REPOSITORY";
  registerPort(project, { ...n, token }, item);
  const driver = project.settings.persistence;
  const entry = `...(config.get("PERSISTENCE_DRIVER", "${driver}") === "${driver}" ? [factory(${token}, (repository) => repository, [${item.className}])] : [])`;
  new Source(project, providers).providers(
    entry,
    {
      factory: "stele-core",
      [token]: from(providers, tokens),
      [item.className]: from(providers, item.file),
    },
    token,
  );
}

function provider(project: Project, kind: Kind, n: Names, item: Component) {
  const hex = project.settings.architecture === "hexagonal";
  const file = hex ? providers : application;
  const imports: Record<string, string> = {
    bind: "stele-core",
    [item.className]: from(file, item.file),
  };
  let key = item.className;
  if (kind === "adapter") {
    const port = component(project, "port", n);
    const existing = project.read(port.file);
    if (existing !== undefined) {
      if (existing !== port.content)
        throw new Error(
          "Bind the custom port " + port.className + " manually in " + file,
        );
      registerPort(project, n, port);
      key = n.token;
      imports[key] = from(file, tokens);
    }
  }
  const scope = kind === "use-case" ? "request" : "singleton";
  const entry = "bind(" + key + ", " + item.className + ")." + scope + "()";
  const editor = new Source(project, file);
  if (hex) editor.providers(entry, imports, key);
  else editor.classList("Application", "providers", entry, imports, key);
}

function routes(project: Project, n: Names, item: Component) {
  const file =
    project.settings.architecture === "module"
      ? item.file.replace(/\.controller\.ts$/, ".routes.ts")
      : item.file.replace(/Controller\.ts$/, "Routes.ts");
  const className = n.name + "Routes";
  const content = `import { RouteGroup, type Router } from "stele-core";
import { ${item.className} } from "${from(file, item.file)}";

export class ${className} extends RouteGroup {
  override register(router: Router) {
    router.get("/${n.kebab}", ${item.className}, "index");
  }
}
`;
  project.create(file, content, true);
  return { file, className };
}

export function register(
  project: Project,
  kind: Exclude<Kind, "entity">,
  n: Names,
  item: Component,
) {
  new Source(project, item.file).validateExport(item.className, kind);
  if (kind === "module") return registerModule(project, item);
  if (kind === "port") return registerPort(project, n, item);
  if (
    kind === "use-case" ||
    kind === "adapter" ||
    (kind === "repository" && project.settings.persistence === "memory")
  )
    return provider(project, kind, n, item);
  const ormConfig = "stele-orm.config.ts";
  if (
    kind === "repository" &&
    project.settings.persistence === "orm" &&
    project.read(ormConfig) !== undefined
  ) {
    const entity = n.name + "Entity";
    const file =
      item.file.slice(0, item.file.lastIndexOf("/")) +
      "/entities/" +
      entity +
      ".ts";
    new Source(project, file).validateExport(entity, "entity");
    new Source(project, ormConfig).entity(entity, from(ormConfig, file));
  }
  if (kind === "repository" && project.settings.architecture === "hexagonal")
    return registerRepository(project, n, item);

  let owner = { file: application, className: "Application" };
  if (project.settings.architecture === "module") {
    const module = component(project, "module", n);
    if (project.read(module.file) === undefined)
      project.create(module.file, module.content);
    registerModule(project, module);
    owner = module;
  }
  const target = kind === "controller" ? routes(project, n, item) : item;
  const key = {
    controller: "groups",
    service: "services",
    repository: "services",
    middleware: "middleware",
    guard: "guards",
  }[kind];
  new Source(project, owner.file).classList(
    owner.className,
    key,
    target.className,
    {
      [target.className]: from(owner.file, target.file),
    },
  );
}
