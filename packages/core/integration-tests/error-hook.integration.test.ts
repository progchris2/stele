import { describe, test, expect } from "vitest";
import {
  Application,
  HttpException,
  Controller,
  Module,
  RouteGroup,
  type Router,
  type HttpContext,
} from "../index";

class ThrowingController extends Controller {
  throwError(_ctx: HttpContext<"/">) {
    throw new Error("Test error from controller");
  }
}

class ThrowingRoutes extends RouteGroup {
  override readonly prefix = "/test";

  register(router: Router) {
    router.get("/", ThrowingController, "throwError");
  }
}

class ThrowingModule extends Module {
  override readonly groups = [ThrowingRoutes];
}

describe("OBS-03: onError hook", () => {
  test("hook receives error and requestId on unhandled error", async () => {
    let capturedError: unknown;
    let capturedRequestId: string | undefined;

    class TestApp extends Application {
      override readonly modules = [ThrowingModule];
    }

    const app = new TestApp({
      onError: (error, requestId) => {
        capturedError = error;
        capturedRequestId = requestId;
      },
    });

    await app.start();
    try {
      const response = await app.fetch(new Request("http://localhost/test/"));

      // Response should still be sanitized 500
      expect(response.status).toBe(500);
      const body = await response.json();
      expect(body).toMatchObject({
        status: 500,
        title: "Internal Server Error",
        code: "INTERNAL_SERVER_ERROR",
      });

      // Hook should have been called with error and requestId
      expect(capturedError).toBeDefined();
      expect(capturedError).toBeInstanceOf(Error);
      expect(capturedError).toMatchObject({ message: "Test error from controller" });
      expect(capturedRequestId).toBeDefined();
      expect(typeof capturedRequestId).toBe("string");
      expect(capturedRequestId!.length).toBeGreaterThan(0);

      // Response should contain the same requestId
      expect((body as any).requestId).toBe(capturedRequestId);
    } finally {
      await app.stop();
    }
  });

  test("response unchanged when hook itself throws", async () => {
    let hookCallCount = 0;

    class TestApp extends Application {
      override readonly modules = [ThrowingModule];
    }

    const app = new TestApp({
      onError: (_error, _requestId) => {
        hookCallCount++;
        throw new Error("Hook error");
      },
    });

    await app.start();
    try {
      const response = await app.fetch(new Request("http://localhost/test/"));

      // Response should still be sanitized 500, unaffected by hook error
      expect(response.status).toBe(500);
      const body = await response.json();
      expect(body).toMatchObject({
        status: 500,
        title: "Internal Server Error",
        code: "INTERNAL_SERVER_ERROR",
      });

      // Hook should have been called once
      expect(hookCallCount).toBe(1);
    } finally {
      await app.stop();
    }
  });

  test("hook not called on HttpException (expected errors)", async () => {
    let hookCalled = false;

    class NotFoundController extends Controller {
      notFound(_ctx: HttpContext<"/">) {
        throw HttpException.notFound({ detail: "Resource not found" });
      }
    }

    class NotFoundRoutes extends RouteGroup {
      override readonly prefix = "/notfound";

      register(router: Router) {
        router.get("/", NotFoundController, "notFound");
      }
    }

    class NotFoundModule extends Module {
      override readonly groups = [NotFoundRoutes];
    }

    class TestApp extends Application {
      override readonly modules = [NotFoundModule];
    }

    const app = new TestApp({
      onError: () => {
        hookCalled = true;
      },
    });

    await app.start();
    try {
      const response = await app.fetch(
        new Request("http://localhost/notfound/"),
      );

      // Should be 404, not 500
      expect(response.status).toBe(404);

      // Hook should NOT have been called (HttpException is expected)
      expect(hookCalled).toBe(false);
    } finally {
      await app.stop();
    }
  });

  test("an async diagnostic failure leaves the custom 500 response redacted", async () => {
    class TestApp extends Application { override readonly modules = [ThrowingModule]; }
    let id = "";
    const app = new TestApp({
      async onError(_, requestId) { id = requestId; throw new Error("private diagnostic"); },
      formatError(problem, headers) { return Response.json({message: problem.title}, {status: problem.status, headers}); },
    });
    try {
      await app.start();
      const response = await app.fetch(new Request("http://localhost/test/"));
      expect(response.status).toBe(500);
      expect(response.headers.get("x-request-id")).toBe(id);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual({message: "Internal Server Error"});
    } finally { await app.stop(); }
  });

  test("application works without onError hook", async () => {
    class TestApp extends Application {
      override readonly modules = [ThrowingModule];
    }

    const app = new TestApp({
      // No onError hook provided
    });

    await app.start();
    try {
      const response = await app.fetch(new Request("http://localhost/test/"));

      // Should still work normally
      expect(response.status).toBe(500);
      const body = await response.json();
      expect(body).toMatchObject({
        status: 500,
        title: "Internal Server Error",
        code: "INTERNAL_SERVER_ERROR",
      });
    } finally {
      await app.stop();
    }
  });
});
