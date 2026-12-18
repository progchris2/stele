import { createHash } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Controller, type HttpContext, HttpException, RouteGroup, type Router, Service } from "stele-core";
import { Playground, SpecRoutes } from "./application";

const directory = fileURLToPath(new URL("../../website/dist-local/", import.meta.url));

// Build a fixed URL allowlist. No part of a request is used to construct a filesystem path.
class StaticFiles extends Service {
  private readonly paths = new Map<string, string>();

  override async start() {
    for await (const path of new Bun.Glob("**/*").scan({ cwd: directory, onlyFiles: true })) {
      const url = "/" + path.replace(/(^|\/)index\.html$/, "$1");
      this.paths.set(url, join(directory, path));
    }
    if (!this.paths.has("/")) throw new Error("Build apps/website before serving it");
  }

  respond(path: string) {
    const file = this.paths.get(path);
    if (!file) {
      if (this.paths.has(path + "/") && !path.startsWith("//")) {
        return new Response(null, {status: 308, headers: {location: path + "/"}});
      }
      const missing = this.paths.get("/404.html");
      if (path.startsWith("/api/") || !missing) throw HttpException.notFound();
      return new Response(Bun.file(missing), {status: 404});
    }
    const cache = path.startsWith("/_astro/") ? "public, max-age=31536000, immutable" : "no-cache";
    return new Response(Bun.file(file), {headers: {"cache-control": cache}});
  }
}

class WebsiteController extends Controller {
  static readonly inject = [StaticFiles] as const;
  constructor(private readonly files: StaticFiles) {
    super();
  }
  read(ctx: HttpContext) {
    return this.files.respond(ctx.pathname);
  }
}

class WebsiteRoutes extends RouteGroup {
  register(router: Router) {
    router.get("/*resource", WebsiteController, "read");
  }
}

export class Website extends Playground {
  override readonly groups = [SpecRoutes, WebsiteRoutes];

  // Astro emits a few inline scripts (e.g. theme selection). Trust only the built scripts.
  static async create(origins?: readonly string[]) {
    const hashes = new Set<string>();
    for await (const path of new Bun.Glob("**/*.html").scan({cwd: directory})) {
      const page = await Bun.file(join(directory, path)).text();
      for (const match of page.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
        if (match[1]) hashes.add("'sha256-" + createHash("sha256").update(match[1]).digest("base64") + "'");
      }
    }
    const policy = [
      "default-src 'self'", "base-uri 'none'", "object-src 'none'", "frame-ancestors 'none'",
      "img-src 'self' data:", "style-src 'self' 'unsafe-inline'", "worker-src 'self' blob:",
      "script-src 'self' 'wasm-unsafe-eval' " + [...hashes].join(" "),
    ].join("; ");
    return new Website(origins, policy);
  }
}
