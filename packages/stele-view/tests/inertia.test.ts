import { it, expect, describe, vi } from "vitest";
import { HttpContext, Next } from "stele-core";
import { Inertia, InertiaProp } from "../src/inertia";
import { Session, Sessions, WebForms, Form } from "../src/forms";

function context(init: RequestInit = {}) {
  const req = new Request("https://stele.test/people?active=true", init);
  return new HttpContext<"/people">(
    req,
    {},
    new URL(req.url).searchParams,
    "request",
    "/people",
  );
}
const inertia = new Inertia({
  assets: {
    script: "/assets/main.js",
    version: "new",
    styles: ["/assets/main.css"],
  },
});
const visit = { "X-Inertia": "true", "X-Inertia-Version": "new" };

describe("Inertia 3", () => {
  it("escapes the page object and title without changing the client data", async () => {
    const unsafe = "</script><b>hello</b>";
    const res = await inertia.render(context(), unsafe, { name: unsafe });
    const html = await res.text();
    expect(html).not.toContain(unsafe);
    expect(html).toContain('<div id="app">');
    expect(html).toContain("/assets/main.css");
    expect(res.headers.get("Vary")).toBe("X-Inertia");
    expect(res.headers.has("X-Inertia")).toBe(false);
    const page = JSON.parse(html.match(/data-page="app">(.+?)<\/script>/)![1]!);
    expect(page.props.name).toBe(unsafe);
    expect(page.url).toBe("/people?active=true");
  });
  it("returns JSON, preserves errors and selects the matching component only", async () => {
    class Pages extends Inertia {
      protected override shared() {
        return { tenant: "test" };
      }
    }
    const pages = new Pages({ assets: { script: "/app.js", version: "new" } });
    const headers = {
      ...visit,
      "X-Inertia-Partial-Component": "Users",
      "X-Inertia-Partial-Data": "tenant, name",
      "X-Inertia-Partial-Except": "name",
    };
    const r = await pages.render(context({ headers }), "Users", {
      name: "Tom",
      id: 2,
    });
    expect(r.headers.get("X-Inertia")).toBe("true");
    expect(r.headers.get("Cache-Control")).toContain("no-store");
    expect((await r.json()).props).toEqual({ tenant: "test", errors: {} });
    const different = await pages.render(context({ headers }), "Login", {
      id: 3,
    });
    expect((await different.json()).props.id).toBe(3);
  });
  it("evaluates deferred and optional class properties only on demand", async () => {
    class Stats extends InertiaProp {
      override readonly mode = "defer";
      calls = 0;
      resolve() {
        return ++this.calls;
      }
    }
    class Other extends InertiaProp {
      override readonly mode = "optional";
      resolve() {
        throw new Error("not requested");
      }
    }
    class Always extends InertiaProp {
      override readonly mode = "always";
      resolve() {
        return "yes";
      }
    }
    const stats = new Stats();
    const data = { stats, optional: new Other(), always: new Always() };
    const first = await (
      await inertia.render(context({ headers: visit }), "Users", data)
    ).json();
    expect(stats.calls).toBe(0);
    expect(first.deferredProps).toEqual({ default: ["stats"] });
    const headers = {
      ...visit,
      "X-Inertia-Partial-Component": "Users",
      "X-Inertia-Partial-Data": "stats",
    };
    const second = await (
      await inertia.render(context({ headers }), "Users", data)
    ).json();
    expect(second.props).toEqual({ stats: 1, always: "yes", errors: {} });
  });
  it("handles changed asset versions, redirects and external visits", async () => {
    const ctx = context({ headers: { ...visit, "X-Inertia-Version": "old" } });
    const res = await inertia.render(ctx, "Users");
    expect(res.status).toBe(409);
    const missing = context({ headers: { "X-Inertia": "true" } });
    expect((await inertia.render(missing, "Users")).status).toBe(409);
    const post = context({ method: "POST", headers: { "X-Inertia": "true" } });
    expect((await inertia.render(post, "Users")).status).toBe(200);
    expect(res.headers.get("X-Inertia-Location")).toBe(ctx.request.url);
    expect(res.headers.get("X-Inertia-Version")).toBe("new");
    expect(res.headers.has("X-Inertia")).toBe(false);
    expect(inertia.redirect("/people").status).toBe(303);
    for (const path of [
      "//example.com",
      "/\\example.com",
      "https://example.com",
      "/a\nb",
    ])
      expect(() => inertia.redirect(path)).toThrow();
    expect(inertia.location(ctx, new URL("https://example.org")).status).toBe(
      409,
    );
    expect(
      inertia.location(context(), new URL("https://example.org")).status,
    ).toBe(303);
  });
});

class Ok extends Next {
  async run() {
    return new Response("ok");
  }
}
describe("sessions and forms", () => {
  it("binds tokens to the session, consumes form data once and redirects errors once", async () => {
    const store = new Sessions();
    const layer = new WebForms(store);
    const start = context();
    const first = await layer.handle(start, new Ok());
    const cookies = first.headers.getSetCookie();
    expect(cookies[0]).toContain("HttpOnly");
    expect(cookies[0]).toContain("Secure");
    expect(cookies[1]).toContain("XSRF-TOKEN");
    const cookie = cookies[0]!.split(";")[0]!;
    const csrf = Session.from(start).csrf;
    for (const headers of [
      { cookie },
      { "x-xsrf-token": csrf },
      { cookie, "x-xsrf-token": "bad" },
      { cookie, "x-xsrf-token": csrf, "sec-fetch-site": "cross-site" },
    ]) {
      await expect(
        layer.handle(context({ method: "POST", headers }), new Ok()),
      ).rejects.toMatchObject({ status: 403 });
    }
    const send = context({
      method: "POST",
      headers: { cookie },
      body: new URLSearchParams({ _token: csrf, message: "hello" }),
    });
    await layer.handle(send, new Ok());
    class Fields extends Form<string> {
      protected validate(fields: URLSearchParams) {
        return { data: fields.toString() };
      }
    }
    expect(await new Fields().submit(send)).toEqual({ data: "message=hello" });
    const post = context({
      method: "PATCH",
      headers: { cookie, "x-xsrf-token": csrf, "X-Inertia-Error-Bag": "edit" },
    });
    class Invalid extends Next {
      async run() {
        return inertia.invalid(post, "/people", { name: "Required" });
      }
    }
    expect((await layer.handle(post, new Invalid())).status).toBe(303);
    for (const errors of [{ edit: { name: "Required" } }, {}]) {
      const read = context({ headers: { cookie, ...visit } });
      class Page extends Next {
        async run() {
          return inertia.render(read, "Users");
        }
      }
      const result = await layer.handle(read, new Page());
      expect((await result.json()).props.errors).toEqual(errors);
    }
  });

  it("caps forms before decoding, rejects missing middleware and unsupported types", async () => {
    expect(() => Session.from(context())).toThrow("WebForms");
    await expect(Form.fields(context())).rejects.toMatchObject({ status: 415 });
    const body = new URLSearchParams({ x: "a".repeat(65537) });
    await expect(
      Form.fields(context({ method: "POST", body })),
    ).rejects.toMatchObject({ status: 413 });
  });

  it("isolates pending requests and rejects stale writes after rotation", async () => {
    const store = new Sessions();
    const initial = new Session();
    initial.set("roles", ["guest"]);
    const id = await store.save("", initial);
    const login = (await store.read(id))!;
    const slow = (await store.read(id))!;
    login.regenerate();
    login.set("roles", ["admin"]);
    expect(slow.get("roles")).toEqual(["guest"]);
    const next = await store.save(id, login);
    expect(next).not.toBe(id);
    expect(await store.read(id)).toBeUndefined();
    await expect(store.save(id, slow)).rejects.toMatchObject({ status: 409 });
    expect((await store.read(next))?.get("roles")).toEqual(["admin"]);
  });

  it("commits explicit writes only and preserves independent concurrent changes", async () => {
    const store = new Sessions();
    const initial = new Session();
    initial.set("profile", { name: "Jane" });
    const id = await store.save("", initial);
    const first = (await store.read(id))!;
    const second = (await store.read(id))!;
    (first.get("profile") as { name: string }).name = "Modified";
    expect(second.get("profile")).toEqual({ name: "Jane" });
    first.set("a", "1");
    second.set("b", "2");
    await store.save(id, first);
    await store.save(id, second);
    const saved = (await store.read(id))!;
    expect(saved.get("a")).toBe("1");
    expect(saved.get("b")).toBe("2");
    expect(saved.get("profile")).toEqual({ name: "Jane" });
  });

  it("expires inactive sessions at their deadline", async () => {
    const now = vi.spyOn(Date, "now");
    try {
      now.mockReturnValue(1000);
      const store = new Sessions({ ttlSeconds: 1 });
      const id = await store.save("", new Session());
      now.mockReturnValue(2000);
      expect(await store.read(id)).toBeUndefined();
    } finally {
      now.mockRestore();
    }
  });

  it("rotates tokens and ids and bounds session count", async () => {
    const sessions = new Sessions({ capacity: 1 });
    const session = new Session();
    const token = session.csrf;
    session.set("id", 1);
    const before = await sessions.save("", session);
    session.regenerate(true);
    const after = await sessions.save(before, session);
    expect(after).not.toBe(before);
    expect(await sessions.read(before)).toBeUndefined();
    expect(session.get("id")).toBeUndefined();
    expect(session.accepts(token)).toBe(false);
    await sessions.save("", new Session());
    expect(await sessions.read(after)).toBeUndefined();
    const id = await sessions.save("", new Session());
    await sessions.stop();
    expect(await sessions.read(id)).toBeUndefined();
  });
});
