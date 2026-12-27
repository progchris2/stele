import { open, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { ConfigService, HttpContext, HttpException, Middleware, Next } from "stele-core";
import type { Inject } from "stele-core";

export interface UploadedFile {
  fieldName: string;
  filename: string;
  tempPath: string;
  size: number;
  type: string;
}

export interface UploadResult {
  fields: Record<string, string>;
  files: UploadedFile[];
}

export interface UploadOptions {
  maxFileSizeBytes?: number;
  maxTotalBytes?: number;
}

/** Sanitize a filename: strip directory components and reject dangerous names. */
export function sanitizeFilename(raw: string): string {
  // Reject null bytes
  if (raw.includes("\0")) {
    throw new HttpException({ status: 400, code: "INVALID_FILENAME" });
  }
  // Take basename only (strip directory components)
  const base = raw.replace(/\\/g, "/").split("/").pop() ?? "";
  if (base === "" || base === "." || base === "..") {
    throw new HttpException({ status: 400, code: "INVALID_FILENAME" });
  }
  // Reject path traversal sequences anywhere in the original name
  if (raw.includes("..")) {
    throw new HttpException({ status: 400, code: "INVALID_FILENAME" });
  }
  // Replace unsafe chars with underscore
  return base.replace(/[^a-zA-Z0-9._-]/g, "_");
}

export class UploadMiddleware extends Middleware {
  static readonly inject = [ConfigService] as const satisfies Inject<
    typeof UploadMiddleware
  >;

  private readonly maxFileSizeBytes: number | undefined;
  private readonly maxTotalBytes: number;

  constructor(
    _config: ConfigService,
    options: UploadOptions = {},
  ) {
    super();
    for (const limit of [options.maxTotalBytes, options.maxFileSizeBytes]) {
      if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1))
        throw new RangeError("Upload byte limits must be positive safe integers");
    }
    this.maxFileSizeBytes = options.maxFileSizeBytes;
    this.maxTotalBytes = options.maxTotalBytes ?? 50_000_000;
  }

  async handle(ctx: HttpContext, next: Next): Promise<Response> {
    const contentType = ctx.headers.get("content-type") ?? "";
    if (!contentType.includes("multipart/form-data")) {
      return next.run();
    }

    const boundedStream = ctx.streamBody(this.maxTotalBytes);
    const reconstructed = new Request(ctx.request, { body: boundedStream });

    let formData: FormData;
    try {
      formData = await reconstructed.formData();
    } catch (err) {
      if (err instanceof HttpException) throw err;
      throw new HttpException({ status: 400, code: "INVALID_MULTIPART" });
    }

    const writtenPaths: string[] = [];
    const fields: Record<string, string> = Object.create(null);
    const files: UploadedFile[] = [];

    try {
      for (const [fieldName, value] of formData.entries()) {
        if (typeof value === "string") {
          fields[fieldName] = value;
          continue;
        }

        // value is a File (Blob with name)
        const file = value as File;
        const size = file.size;

        if (this.maxFileSizeBytes !== undefined && size > this.maxFileSizeBytes) {
          throw new HttpException({ status: 413, code: "FILE_TOO_LARGE" });
        }

        const sanitizedName = sanitizeFilename(file.name);
        const tempPath = join(tmpdir(), "stele-upload-" + randomUUID() + "-" + sanitizedName);
        ctx.signal.throwIfAborted();
        const handle = await open(tempPath, "wx", 0o600);
        writtenPaths.push(tempPath);
        try {
          const reader = file.stream().getReader();
          try {
            for (;;) {
              const chunk = await reader.read();
              if (chunk.done) break;
              await handle.writeFile(chunk.value, { signal: ctx.signal });
            }
          } finally {
            reader.releaseLock();
          }
        } finally {
          await handle.close();
        }

        files.push({
          fieldName,
          filename: sanitizedName,
          tempPath,
          size,
          type: file.type,
        });
      }
      ctx.signal.throwIfAborted();
      ctx.state.set("upload", { fields, files } satisfies UploadResult);
      const response = await next.run();
      if (!response.ok) await cleanup();
      return response;
    } catch (err) {
      await cleanup();
      throw err;
    }

    async function cleanup() {
      ctx.state.delete("upload");
      await Promise.all(writtenPaths.map((path) => unlink(path).catch(() => undefined)));
    }
  }
}
