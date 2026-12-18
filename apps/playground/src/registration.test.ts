import { expect, test } from "bun:test";
import {
  Application, ConfigService, Controller, Guard, type HttpContext,
  HttpException, InMemoryLoggerAdapter, Middleware, type Next,
  RouteGroup, type Router, Service, Validator,
} from "stele-core";
import { z } from "zod";

class Signup extends Validator {
  override readonly bodyRequired = true;
  readonly schemas = {
    body: z.strictObject({
      email: z.string().trim().email().max(254),
    }),
  };
}

class RegistrationOpen extends Guard {
  static readonly inject = [ConfigService] as const;
  constructor(private readonly config: ConfigService) {
    super();
  }

  allows() {
    return this.config.get("SIGNUPS") === "open";
  }
}

class Receipt extends Middleware {
  async handle(ctx: HttpContext, next: Next) {
    const response = await next.run();
    response.headers.set("X-Receipt", ctx.requestId);
    return response;
  }
}

class Users extends Service {
  private readonly emails = new Set<string>();

  register(email: string) {
    if (this.emails.has(email)) {
      throw new HttpException({
        status: 409, code: "EMAIL_TAKEN",
      });
    }
    this.emails.add(email);
    return { id: this.emails.size, email };
  }
}

class Accounts extends Controller {
  static readonly inject = [Users] as const;
  constructor(private readonly users: Users) {
    super();
  }

  create(ctx: HttpContext<"/users", Signup>) {
    const { email } = ctx.validated.body;
    const user = this.users.register(email);
    return Response.json(user, { status: 201 });
  }
}

class Routes extends RouteGroup {
  register(router: Router) {
    router.post("/users", Accounts, "create", {
      middleware: [Receipt],
      guards: [RegistrationOpen],
      validator: Signup,
    });
  }
}

class Api extends Application {
  override readonly groups = [Routes];

  constructor(open: boolean) {
    super({
      logger: new InMemoryLoggerAdapter("error"),
      config: new ConfigService({
        SIGNUPS: open ? "open" : "closed",
      }),
    });
  }

  signup(email: string) {
    return this.fetch(new Request("http://local/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
    }));
  }
}

test("POST /users", async () => {
  const app = new Api(true);
  await app.start();
  try {
    const res = await app.signup(" ada@example.org ");
    expect(res.status).toBe(201);
    expect(res.headers.get("X-Receipt")).toBeTruthy();
    expect(await res.json()).toEqual({
      id: 1, email: "ada@example.org",
    });
    expect((await app.signup("ada")).status).toBe(400);
    expect((await app.signup("ada@example.org")).status).toBe(409);
  } finally {
    await app.stop();
  }
});

test("Closed registration precedes validation", async () => {
  const app = new Api(false);
  await app.start();
  try {
    expect((await app.signup("ada")).status).toBe(403);
  } finally {
    await app.stop();
  }
});
