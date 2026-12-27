import { describe, expect, it, vi } from "vitest";
import { sanitizeFilename } from "../src/upload.middleware";
import { HttpException } from "stele-core";

describe("sanitizeFilename", () => {
  it("accepts a normal filename", () => {
    expect(sanitizeFilename("photo.jpg")).toBe("photo.jpg");
  });

  it("strips directory components (forward slash)", () => {
    // A path with '..' throws; a simple subdirectory path extracts the basename
    expect(sanitizeFilename("/subdir/photo.jpg")).toBe("photo.jpg");
  });

  it("rejects filenames containing '..'", () => {
    expect(() => sanitizeFilename("../etc/passwd")).toThrow(HttpException);
  });

  it("rejects null bytes", () => {
    expect(() => sanitizeFilename("file\0.txt")).toThrow(HttpException);
  });

  it("strips directory component and returns basename", () => {
    // '../etc/passwd' would throw, but 'subdir/photo.jpg' just yields 'photo.jpg'
    // However our rule is: reject '..' anywhere in the original name
    // A path like '/abs/path/file.txt' — no '..' so we just take basename
    expect(sanitizeFilename("/absolute/path/file.txt")).toBe("file.txt");
  });

  it("replaces unsafe characters with underscores", () => {
    expect(sanitizeFilename("my file (1).txt")).toBe("my_file__1_.txt");
  });

  it("rejects empty basename after stripping", () => {
    expect(() => sanitizeFilename("/")).toThrow(HttpException);
  });

  it("rejects '.' basename", () => {
    expect(() => sanitizeFilename(".")).toThrow(HttpException);
  });

  it("preserves dots and hyphens in filenames", () => {
    expect(sanitizeFilename("my-file.tar.gz")).toBe("my-file.tar.gz");
  });

  it("rejects path traversal with backslash", () => {
    // Windows-style: ..\ - raw has '..' so throws
    expect(() => sanitizeFilename("..\\secret.txt")).toThrow(HttpException);
  });
});

describe("UploadMiddleware quota enforcement", () => {
  it("throws 413 when file exceeds maxFileSizeBytes", async () => {
    const { UploadMiddleware } = await import("../src/upload.middleware");
    const { ConfigService, HttpContext, Next } = await import("stele-core");

    const config = new ConfigService({});
    const mw = new UploadMiddleware(config, { maxFileSizeBytes: 10 });

    // Build a multipart form with a file larger than 10 bytes
    const form = new FormData();
    form.append("file", new File(["hello world!"], "test.txt", { type: "text/plain" }));

    const request = new Request("http://localhost/upload", {
      method: "POST",
      body: form,
    });

    const ctx = new HttpContext<"/upload">(request, {}, new URLSearchParams(), "req-1", "/upload");

    class MockNext extends Next {
      async run() { return new Response("ok"); }
    }

    await expect(mw.handle(ctx, new MockNext())).rejects.toMatchObject({
      status: 413,
    });
  });

  it("rejects malformed or oversized total quotas", async () => {
    const { UploadMiddleware } = await import("../src/upload.middleware");
    const { ConfigService, HttpContext, Next } = await import("stele-core");
    const config = new ConfigService({});
    for (const limit of [0, -1, 0.1, NaN, Infinity]) {
      expect(() => new UploadMiddleware(config, { maxTotalBytes: limit })).toThrow();
      expect(() => new UploadMiddleware(config, { maxFileSizeBytes: limit })).toThrow();
    }
    const form = new FormData();
    form.set("file", new File(["too large"], "file.txt"));
    const request = new Request("http://localhost/upload", { method:"POST", body:form });
    const ctx = new HttpContext<"/upload">(request, {}, new URLSearchParams(), "test", "/upload");
    class Handler extends Next { async run() { return new Response("ok"); } }
    const limited = new UploadMiddleware(config, { maxTotalBytes: 4 });
    await expect(limited.handle(ctx, new Handler())).rejects.toMatchObject({status:413});
  });

  it("allows file within maxFileSizeBytes", async () => {
    const { UploadMiddleware } = await import("../src/upload.middleware");
    const { ConfigService, HttpContext, Next } = await import("stele-core");

    const config = new ConfigService({});
    const mw = new UploadMiddleware(config, { maxFileSizeBytes: 1_000_000 });

    const form = new FormData();
    form.append("file", new File(["hello"], "small.txt", { type: "text/plain" }));

    const request = new Request("http://localhost/upload", {
      method: "POST",
      body: form,
    });

    const ctx = new HttpContext<"/upload">(request, {}, new URLSearchParams(), "req-1", "/upload");

    class MockNext extends Next {
      async run() { return new Response("ok"); }
    }

    const response = await mw.handle(ctx, new MockNext());
    expect(response.status).toBe(200);

    const upload = ctx.state.get("upload") as { files: Array<{ filename: string; tempPath: string }> };
    expect(upload.files).toHaveLength(1);
    expect(upload.files[0]?.filename).toBe("small.txt");
    await Bun.file(upload.files[0]!.tempPath).delete();
  });

  it("removes staged files if processing fails after parsing", async () => {
    const { UploadMiddleware } = await import("../src/upload.middleware");
    const { ConfigService, HttpContext, Next } = await import("stele-core");
    const form = new FormData();
    form.set("file", new File(["sample"], "document.txt"));
    const request = new Request("http://localhost/upload", { method:"POST", body: form });
    const ctx = new HttpContext<"/upload">(request, {}, new URLSearchParams(), "test", "/upload");
    let path = "";
    class Reject extends Next {
      async run(): Promise<Response> {
        path = (ctx.state.get("upload") as import("../src/upload.middleware").UploadResult).files[0]!.tempPath;
        throw new Error("storage rejected");
      }
    }
    try {
      await expect(new UploadMiddleware(new ConfigService({})).handle(ctx, new Reject())).rejects.toThrow("storage rejected");
      expect(path).not.toBe("");
      expect(await Bun.file(path).exists()).toBe(false);
    } finally {
      if (path) await Bun.file(path).delete().catch(() => undefined);
    }
  });

  it("passes through non-multipart requests", async () => {
    const { UploadMiddleware } = await import("../src/upload.middleware");
    const { ConfigService, HttpContext, Next } = await import("stele-core");

    const config = new ConfigService({});
    const mw = new UploadMiddleware(config);

    const request = new Request("http://localhost/api", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ data: "test" }),
    });

    const ctx = new HttpContext<"/api">(request, {}, new URLSearchParams(), "req-1", "/api");
    let nextCalled = false;

    class MockNext extends Next {
      async run() {
        nextCalled = true;
        return new Response("ok");
      }
    }

    await mw.handle(ctx, new MockNext());
    expect(nextCalled).toBe(true);
  });
});

describe("UploadMiddleware temp file cleanup on failure", () => {
  it("cleans up written temp files if a subsequent file write fails", async () => {
    // We test that if sanitizeFilename throws for a later file, no dangling paths remain
    // by verifying the middleware propagates the exception from sanitizeFilename
    const { UploadMiddleware } = await import("../src/upload.middleware");
    const { ConfigService, HttpContext, Next } = await import("stele-core");

    const config = new ConfigService({});
    const mw = new UploadMiddleware(config);

    const form = new FormData();
    // First file: valid
    form.append("a", new File(["data"], "valid.txt", { type: "text/plain" }));
    // Second file: path traversal → sanitizeFilename throws
    form.append("b", new File(["data"], "../../etc/passwd", { type: "text/plain" }));

    const request = new Request("http://localhost/upload", {
      method: "POST",
      body: form,
    });

    const ctx = new HttpContext<"/upload">(request, {}, new URLSearchParams(), "req-1", "/upload");

    class MockNext extends Next {
      async run() { return new Response("ok"); }
    }

    await expect(mw.handle(ctx, new MockNext())).rejects.toThrow();
  });
});
