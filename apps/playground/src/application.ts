import manifest from "../package.json";
import {
  Application, Controller, Module, RouteGroup, type Router, Service,
  type OpenApiDocument,
} from "stele-core";
import { HelloRoutes } from "./hello";
import { UserRoutes } from "./users";
import { MessageRoutes } from "./validation";

class Demos extends Module {
  override readonly groups = [HelloRoutes, UserRoutes, MessageRoutes];
}

// Keep UI assets and the contract endpoint out of the examples' API document.
export class Examples extends Application {
  override readonly modules = [Demos];

  async contract() {
    return (await this.inspect()).openApi({ title: "Stele examples", version: manifest.dependencies["stele-core"] });
  }
}

class Contract extends Service {
  document!: OpenApiDocument;

  override async start() {
    this.document = await new Examples({ health: false }).contract();
  }
}

class SpecController extends Controller {
  static readonly inject = [Contract] as const;

  constructor(private readonly contract: Contract) {
    super();
  }

  show() {
    return this.contract.document;
  }
}

export class SpecRoutes extends RouteGroup {
  register(router: Router) {
    router.get("/api/openapi.json", SpecController, "show");
  }
}

export class Playground extends Examples {
  override readonly groups: readonly (new () => RouteGroup)[] = [SpecRoutes];

  constructor(origins: readonly string[] = [
    "http://localhost:4321", "http://127.0.0.1:4321",
    "http://localhost:4545", "http://127.0.0.1:4545",
  ], contentSecurityPolicy?: string) {
    super({
      security: {
        allowedOrigins: origins,
        ...(contentSecurityPolicy ? { contentSecurityPolicy } : {}),
      },
      rateLimit: { limit: 300, windowMs: 60_000, excludeHealth: true },
    });
  }
}
