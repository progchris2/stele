import { Service, type HttpContext } from "stele-core";
import type { Assets } from "./vite";
import { Session } from "./forms";

export interface InertiaOptions {
  readonly title?: string;
  readonly lang?: string;
  readonly assets?: Assets;
}

/** Subclass to fetch expensive properties only when selected by the client. */
export abstract class InertiaProp {
  declare private propBrand: void;
  readonly mode: "normal" | "optional" | "always" | "defer" = "normal";
  readonly group: string = "default";
  abstract resolve(context: HttpContext): unknown;
}

export class Inertia extends Service {
  constructor(private readonly options: InertiaOptions = {}) {
    super();
  }

  protected shared(
    _context: HttpContext,
  ): Record<string, unknown> | Promise<Record<string, unknown>> {
    return {};
  }

  private static list(value: string | null) {
    return new Set(
      value
        ?.split(",")
        .map((key) => key.trim())
        .filter(Boolean),
    );
  }

  private static escape(text: string) {
    return text
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

  async render(
    context: HttpContext,
    component: string,
    data: Record<string, unknown> = {},
    assets: Assets = this.options.assets ?? { script: "/assets/app.js" },
  ) {
    const request = context.request;
    const url = new URL(request.url);
    const path = url.pathname + url.search;
    const visit = request.headers.get("X-Inertia") === "true";
    const version = assets.version ?? "";
    const previous = request.headers.get("X-Inertia-Version") ?? "";
    const headers = new Headers({
      Vary: "X-Inertia",
      "Cache-Control": "private, no-store",
    });
    if (visit && request.method === "GET" && previous !== version) {
      headers.set("X-Inertia-Location", url.href);
      headers.set("X-Inertia-Version", version);
      return new Response(null, { status: 409, headers });
    }

    const same =
      visit && request.headers.get("X-Inertia-Partial-Component") === component;
    const only = Inertia.list(
      same ? request.headers.get("X-Inertia-Partial-Data") : null,
    );
    const except = Inertia.list(
      same ? request.headers.get("X-Inertia-Partial-Except") : null,
    );
    const partial = only.size > 0 || except.size > 0;
    const deferred: Record<string, string[]> = Object.create(null);
    const props: Record<string, unknown> = Object.create(null);
    const session = Session.current(context);
    const fields = { ...(await this.shared(context)), ...data };
    for (const [key, value] of Object.entries(fields)) {
      const mode = value instanceof InertiaProp ? value.mode : "normal";
      if (mode !== "always" && key !== "errors") {
        if (partial && ((only.size && !only.has(key)) || except.has(key)))
          continue;
        if (value instanceof InertiaProp && mode === "defer" && !partial) {
          (deferred[value.group] ??= []).push(key);
          continue;
        }
        if ((mode === "optional" || mode === "defer") && !only.has(key))
          continue;
      }
      props[key] =
        value instanceof InertiaProp ? await value.resolve(context) : value;
    }
    props.errors ??= session?.pull("errors") ?? {};
    const flash = session?.pull("flash");
    const page = {
      component,
      props,
      url: path,
      version,
      ...(Object.keys(deferred).length ? { deferredProps: deferred } : {}),
      ...(flash ? { flash } : {}),
    };
    if (visit) {
      headers.set("X-Inertia", "true");
      return Response.json(page, { headers });
    }

    const escaped = JSON.stringify(page)
      .replaceAll("<", "\\u003c")
      .replaceAll(">", "\\u003e")
      .replaceAll("&", "\\u0026");
    const style = (assets.styles ?? [])
      .map(
        (href) => '<link rel="stylesheet" href="' + Inertia.escape(href) + '">',
      )
      .join("");
    const html =
      '<!doctype html><html lang="' +
      Inertia.escape(this.options.lang ?? "en") +
      '"><head>' +
      '<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
      "<title>" +
      Inertia.escape(this.options.title ?? component) +
      "</title>" +
      style +
      '<script type="module" src="' +
      Inertia.escape(assets.script) +
      '"></script></head><body>' +
      '<script type="application/json" data-page="app">' +
      escaped +
      '</script><div id="app"></div></body></html>';
    headers.set("Content-Type", "text/html; charset=utf-8");
    return new Response(html, { headers });
  }

  redirect(path: string) {
    if (!/^\/(?!\/)/.test(path) || /[\\\p{Cc}]/u.test(path))
      throw new TypeError("Expected a local redirect");
    return new Response(null, {
      status: 303,
      headers: {
        Location: path,
        Vary: "X-Inertia",
        "Cache-Control": "no-store",
      },
    });
  }

  invalid(context: HttpContext, path: string, errors: Record<string, string>) {
    const bag = context.headers.get("X-Inertia-Error-Bag");
    Session.from(context).set("errors", bag ? { [bag]: errors } : errors);
    return this.redirect(path);
  }

  location(context: HttpContext, destination: URL) {
    if (!["http:", "https:"].includes(destination.protocol))
      throw new TypeError("Invalid protocol");
    if (context.headers.get("X-Inertia") !== "true")
      return Response.redirect(destination.href, 303);
    return new Response(null, {
      status: 409,
      headers: {
        "X-Inertia-Location": destination.href,
        Vary: "X-Inertia",
        "Cache-Control": "no-store",
      },
    });
  }
}
