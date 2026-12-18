# Stele View 1.0.0

One optional package for Bun 1.4.2+ and `stele-core@^1.0.1`. Existing API projects can keep their routes and add just one page at a time. No core upgrade is needed for projects already using 1.0.1.

| Import | Use |
| --- | --- |
| `stele-view/twig` | `View`, `TwigFilter` and `ViewComponent` |
| `stele-view/inertia` | `Inertia` and `InertiaProp` for Inertia 3 clients |
| `stele-view/web-components` | Browser-only `WebComponent` base class |
| `stele-view/vite` | `Vite` service for a production manifest and its assets |
| `stele-view/forms` | `WebForms`, `Sessions`, `Session` and `Form` |

The root export contains server classes only. Use the individual entry points to avoid loading Twig when serving Inertia. Install the client adapter for your chosen framework separately. The generated projects do this for you.

## Try a project

From a repository checkout, use the candidate archives before npm publication.

```sh
bun install --frozen-lockfile
bun run view:verify --keep
```

Open the printed folder. Choose `demo-twig`, `demo-inertia-vue`, `demo-inertia-react` or `demo-inertia-svelte`. Run `bun start` in one project and open http://127.0.0.1:4444/. The four projects contain their own lockfiles, client builds, tests and copies of the installed packages. Keep their adjacent archives for reinstalls.

After both packages are published, generate a fresh project or add the library to a server.

```sh
bunx create-stele@1.1.0 notes --template twig --package-manager bun --install
cd notes
bun run dev
```

In an existing application, use `bun add stele-view@^1.0.0` and keep a single compatible installation of `stele-core`. Register methods of a controller through a route group as usual. Controllers and services are reused. Keep request-specific data on the request context.

## Twig

Create `views/hello.twig` and use the injected service.

```twig
{% extends "layout.twig" %}
{% block content %}<h1>Hello {{ name }}</h1>{% endblock %}
```

The layout in `views/layout.twig` can contain `<main>{% block content %}{% endblock %}</main>`. The controller returns a native Response.

```ts
import { Controller } from "stele-core";
import { View } from "stele-view/twig";

export class Welcome extends Controller {
  static readonly inject = [View] as const;
  constructor(private readonly view: View) { super(); }

  index() {
    return this.view.render("hello", { name: "Ada" });
  }
}
```

- `render(template, data, init)` accepts a response status and headers. `html(template, data)` returns a string. A `ViewComponent` subclass can supply a template name and a synchronous or asynchronous `data()` method instead.
- Compose layouts with `extends`, `block`, `include`, macros and `embed` for named slots. Only regular, visible `.twig` files in the configured directory enter the loader. Symlinks are skipped.
- A subclass of `View` can pass `{ directory, strict, reload, filters }` to its parent. Extend `TwigFilter`, give it a `name` and an `apply(value)` method, then pass an instance in `filters`. Use Stele's constructor injection for any services the filter needs.
- Service startup compiles templates to an in-memory syntax tree cache. `await view.reload()` atomically replaces a valid snapshot. Set `reload: true` only for local editing to rebuild on each render. Missing variables fail by default.
- Templates are trusted application source. Pass plain data. HTML escaping is enabled, including in inherited blocks and macros. Avoid `raw` for user data. Check URL schemes yourself and use the appropriate context-specific escaping when embedding data in scripts, attributes or styles.

The runtime embeds [Twing](https://twing.nightlycommit.com/) 7.3.1 under its [BSD license](LICENSE-TWING) with adapted Locutus 3 imports and HTML escaping for separately compiled blocks and macros. The build reproduces it from the locked dependency with `bun run view:prepare`. The supported dialect is Twing's Twig implementation. PHP extensions and Blade directives are outside this contract.

## Inertia

Use the current HTTP context for every response. Provide only fields the browser may receive.

```ts
import { Controller, type HttpContext } from "stele-core";
import { Inertia } from "stele-view/inertia";
import { Vite } from "stele-view/vite";

export class Schedule extends Controller {
  static readonly inject = [Inertia, Vite] as const;
  constructor(private readonly pages: Inertia, private readonly assets: Vite) { super(); }

  async index(ctx: HttpContext) {
    return this.pages.render(ctx, "Agenda", { slots: ["Bookbinding"] },
      await this.assets.assets("client/app.ts"));
  }
}
```

The initial HTML contains a JSON page script and the `app` root. Later visits receive JSON and `Vary: X-Inertia`. Define a client resolver for each page. The examples use the official Vue, React and Svelte adapters. The server implements the following [Inertia 3 protocol](https://laravel.com/inertia/docs/the-protocol) features.

- Asset version conflicts on GET return 409 and a full reload location. Use `redirect("/path")` for local 303 redirects and `location(ctx, trustedUrl)` for external destinations.
- Override `shared(ctx)` in a subclass for common data. Extend `InertiaProp` and implement `resolve(ctx)` to load only selected properties. Modes are `normal`, `optional`, `always` and `defer`. Deferred groups use `group`. Partial data and exclusions apply to a matching component.
- `invalid(ctx, path, errors)` uses the session to redirect with validation errors and supports named error bags. `Session.from(ctx).set("flash", {message: "Saved"})` sends one-time flash data.
- The frontend mounts on the client. A separate JavaScript SSR service, history encryption, merge and polling extensions are outside the 1.0 contract.

## Assets and Web Components

Vite 8 should emit `dist/.vite/manifest.json` with `build.manifest: true` and entries under `assets/`. Inject the `Vite` service and register a controller method on `/assets/*file` returning `this.vite.serve(ctx.pathname)`. Only manifest files inside the build are served. Use `entry(name)` for the startup snapshot or `await assets(name)` to recheck the manifest during development. Run `bun run dev:assets` separately to watch the client build and refresh the browser after a rebuild.

```ts
import { WebComponent } from "stele-view/web-components";

class Greeting extends WebComponent {
  static readonly observedAttributes = ["name"];
  protected render() {
    return "Hello " + (this.getAttribute("name") ?? "world");
  }
}
Greeting.define("stele-greeting");
```

Use `<stele-greeting name="Ada"></stele-greeting>` in any page. Strings become text nodes. Return a DOM node for structured content, including native slots. The base class manages an open shadow root, observed attribute updates, and an abort signal for listeners registered in `connected(signal)`. Use `disconnected()` for additional cleanup, `update()` for local state changes and `emit(name, detail)` for bubbling, composed events.

## Browser requests and sessions

Register `WebForms` as middleware on both the GET and the matching mutation routes. Configure the exact allowed browser origin and a CSP allowing your own assets in the Stele application. The generated layout sets the same-origin referrer policy so native forms send an origin. Keep the public production origin on HTTPS.

- The session cookie is HTTP-only, secure and host-only by default. Local HTTP needs a `Sessions` subclass with `secure: false`, bound through `ServiceOverride`. The examples derive this from `APP_ORIGIN`.
- Include `Session.from(ctx).csrf` in a hidden `_token` field or send the matching `X-XSRF-TOKEN` / `X-CSRF-TOKEN` header. The official clients read the `XSRF-TOKEN` cookie. Unsafe requests require an existing session and a valid token.
- Extend `Form<T>` and implement `validate(fields)`, returning `{data}` or `{errors}`. Call `submit(ctx)` for URL-encoded bodies up to 64 KiB. For JSON, keep using Stele's class-based `Validator` with a CSRF header.
- Call `session.regenerate()` at sign-in and `session.regenerate(true)` to rotate and clear data at sign-out. The default store is process-local, bounded to 10,000 sessions, expiring after 30 minutes of inactivity. A restart loses sessions. Each request reads an isolated copy. Store structured-cloneable values with `set`, including after editing a nested object. The store merges changes to distinct keys, keeps the last save for a given key and rejects late saves after rotation or expiry with 409. For multiple processes, extend `Sessions` and override `read` and `save` using a shared store. Rehydrate with `new Session(state)`, save `session.snapshot(latestState)` atomically, enforce expiry and rotate the key on `session.rotated`. Treat the whole snapshot as private server data.

## Verification

Run `bun run verify` for type checks, tests, lint, packaging and isolated installs. `BROWSER_CHANNEL=chrome bun run view:browser` checks the four clients in Chrome. `bun run view:bench` exercises local HTTP with twelve concurrent clients per project. These measurements depend on the machine and include the server and client on the same host.
