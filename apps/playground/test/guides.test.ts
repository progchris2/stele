import { expect, test } from "bun:test";
import {
  Application,
  Controller,
  type HttpContext,
  InMemoryLoggerAdapter,
  Middleware,
  type Next,
  RouteGroup,
  type Router,
} from "stele-core";
import { MessageRoutes } from "../src/validation";
import { Users } from "../src/users";

class UserController extends Controller {
  constructor(private readonly users: Users) {
    super();
  }
  show() {
    return this.users.find("1");
  }
}

class BrokenRoutes extends RouteGroup {
  register(router: Router) {
    // @ts-expect-error Missing inject must fail type checking and Bun startup.
    router.get("/users", UserController, "show");
  }
}

class MissingDependency extends Application {
  override readonly groups = [BrokenRoutes];
}

test("the published core reports the missing constructor dependency at startup", async () => {
  const app = new MissingDependency();
  try {
    await expect(app.start()).rejects.toThrow(
      "UserController: declare constructor dependencies in static inject",
    );
  } finally {
    await app.stop();
  }
});

class Twice extends Middleware {
  async handle(_ctx: HttpContext, next: Next) {
    await next.run();
    return next.run();
  }
}

class Echo extends Controller {
  static calls = 0;
  read(ctx: HttpContext<"/users/:id">) {
    return { id: ctx.params.id };
  }
  once() {
    Echo.calls++;
    return { ok: true };
  }
}

class Routes extends RouteGroup {
  register(router: Router) {
    router.get("/users/:id", Echo, "read");
    router.get("/twice", Echo, "once", { middleware: [Twice] });
  }
}

class Api extends Application {
  override readonly groups = [Routes, MessageRoutes];
}

test("published HTTP examples match path, middleware and validation behavior", async () => {
  const app = new Api({ logger: new InMemoryLoggerAdapter("error") });
  await app.start();
  try {
    const user = await app.fetch(new Request("http://local/users/John%20Doe"));
    expect(await user.json()).toEqual({ id: "John%20Doe" });
    const twice = await app.fetch(new Request("http://local/twice"));
    expect(twice.status).toBe(500);
    expect(Echo.calls).toBe(1);
    const invalid = await app.fetch(
      new Request("http://local/api/messages", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Request-ID": "demo-400",
        },
        body: JSON.stringify({ text: "Hi" }),
      }),
    );
    expect(invalid.status).toBe(400);
    expect(invalid.headers.get("content-type")).toContain(
      "application/problem+json",
    );
    const guide = await Bun.file(
      new URL("../../website/src/content/docs/validation.md", import.meta.url),
    ).text();
    const expected = JSON.parse(guide.split("```json\n")[1]!.split("```")[0]!);
    expect(await invalid.json()).toEqual(expected);
  } finally {
    await app.stop();
  }
});
