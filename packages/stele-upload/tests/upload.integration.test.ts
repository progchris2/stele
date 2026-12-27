import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  Application,
  ConfigService,
  Controller,
  HttpContext,
  Middleware,
  Next,
  RouteGroup,
  Router,
} from "stele-core";
import type { Inject } from "stele-core";
import { UploadMiddleware } from "stele-upload";
import type { UploadResult } from "stele-upload";

class UploadController extends Controller {
  static readonly inject = [] as const satisfies Inject<typeof UploadController>;

  constructor() {
    super();
  }

  async handle(ctx: HttpContext): Promise<Response> {
    const upload = ctx.state.get("upload") as UploadResult | undefined;
    if (!upload) {
      return new Response("no upload", { status: 400 });
    }
    for (const file of upload.files) await Bun.file(file.tempPath).delete();
    return Response.json({
      files: upload.files.map((f) => ({ filename: f.filename, size: f.size })),
      fields: upload.fields,
    });
  }
}

class UploadGroup extends RouteGroup {
  override readonly middleware = [UploadMiddleware];

  register(router: Router): void {
    router.post("/upload", UploadController, "handle");
  }
}

class TestApp extends Application {
  override readonly groups = [UploadGroup];
}

describe("UploadMiddleware integration", () => {
  const app = new TestApp({
    config: new ConfigService({}),
  });

  beforeAll(async () => {
    await app.listen(0);
  });

  afterAll(async () => {
    await app.stop();
  });

  it("POST with small file → 200 and file recorded", async () => {
    const form = new FormData();
    form.append("photo", new File(["hello world"], "test.jpg", { type: "image/jpeg" }));
    form.append("title", "my upload");

    const response = await fetch(`http://localhost:${app.port}/upload`, {
      method: "POST",
      body: form,
    });

    expect(response.status).toBe(200);
    const body = await response.json() as {
      files: Array<{ filename: string; size: number }>;
      fields: Record<string, string>;
    };
    expect(body.files).toHaveLength(1);
    expect(body.files[0]?.filename).toBe("test.jpg");
    expect(body.files[0]?.size).toBe(11);
    expect(body.fields["title"]).toBe("my upload");
  });

  it("POST with oversized file → 413", async () => {
    class SmallLimitMw extends Middleware {
      static readonly inject = [] as const satisfies Inject<typeof SmallLimitMw>;

      async handle(ctx: HttpContext, next: Next): Promise<Response> {
        const { ConfigService: CS } = await import("stele-core");
        const inner = new UploadMiddleware(new CS({}), { maxFileSizeBytes: 5 });
        return inner.handle(ctx, next);
      }
    }

    class SmallController extends Controller {
      static readonly inject = [] as const satisfies Inject<typeof SmallController>;
      constructor() { super(); }
      handle(): Response { return new Response("ok"); }
    }

    class SmallGroup extends RouteGroup {
      override readonly middleware = [SmallLimitMw];
      register(router: Router): void {
        router.post("/upload", SmallController, "handle");
      }
    }

    class SmallApp extends Application {
      override readonly groups = [SmallGroup];
    }

    const smallApp = new SmallApp({ config: new ConfigService({}) });
    await smallApp.listen(0);
    try {
      const form = new FormData();
      form.append("file", new File(["hello world!"], "big.txt", { type: "text/plain" }));

      const response = await fetch(`http://localhost:${smallApp.port}/upload`, {
        method: "POST",
        body: form,
      });

      expect(response.status).toBe(413);
    } finally {
      await smallApp.stop();
    }
  });
});
