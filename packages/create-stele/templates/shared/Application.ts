import {
  Controller,
  Application as Server,
  type ConfigService,
  RouteGroup,
  type Router,
  ServiceOverride,
} from "stele-core";
import { Sessions, WebForms } from "stele-view/forms";
import { Page } from "./Page";

const origin =
  process.env.APP_ORIGIN ?? "http://127.0.0.1:" + (process.env.PORT || "4444");

class BrowserSessions extends Sessions {
  constructor() {
    super({ secure: new URL(origin).protocol === "https:" });
  }
}

class SiteIcon extends Controller {
  icon() {
    return new Response(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="22" cy="11" r="9" fill="#ed501b"/><path d="M5 8L18 4V30H4Z" fill="#292e29"/></svg>',
      {
        headers: { "Content-Type": "image/svg+xml" },
      },
    );
  }
}

class Routes extends RouteGroup {
  register(router: Router) {
    router.get("/favicon.ico", SiteIcon, "icon");
    router.get("/assets/*file", Page, "asset");
    router.get("/", Page, "index", { middleware: [WebForms] });
    router.post("/", Page, "save", {
      ...Page.saveOptions,
      middleware: [WebForms],
    });
  }
}

export class Application extends Server {
  override readonly groups = [Routes];

  shutdown(signal: string): void {
    void this.stop().catch((error: unknown) => {
      console.error("Shutdown failed", signal, error);
      process.exitCode = 1;
    });
  }

  constructor(options: { config?: ConfigService } = {}) {
    super({
      ...options,
      overrides: [new ServiceOverride(Sessions, BrowserSessions)],
      security: {
        allowedOrigins: [origin],
        contentSecurityPolicy:
          "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'",
      },
    });
  }
}
