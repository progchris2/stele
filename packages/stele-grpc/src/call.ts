import {
  constants,
  type Http2ServerRequest,
  type Http2ServerResponse,
} from "node:http2";
import {
  Code,
  ConnectError,
  createContextValues,
  type ConnectRouter,
  type ContextKey,
} from "@connectrpc/connect";
import {
  rejectInvalidNodeRequest,
  universalRequestFromNodeRequest,
} from "@connectrpc/connect-node";
import type { OperationMeta } from "stele-core";
import type { GrpcRoute } from "./method";
import { metadata, snapshot } from "./metadata";
import type { GrpcServer } from "./server";
import { fail, operationStatus } from "./status";
import { requestFrames, responses, writeFrame } from "./stream";

// TransportInstance.close() runs after Core has drained its operations. Give
// the last response a bounded opportunity to cross the HTTP/2 flow-control
// window, even if the remaining application shutdown budget is not exposed.
const writeDrainMs = 25;

export function reply(
  res: Http2ServerResponse,
  status: number,
  body?: Uint8Array,
) {
  if (res.destroyed || res.writableEnded) return;
  const { stream } = res;
  // A refused caller may never finish sending. Let the HTTP/2 compatibility
  // layer flush its trailers first, then stop only the remaining request body.
  if (!res.req.complete)
    stream.once("wantTrailers", () => {
      setImmediate(() => {
        if (!stream.destroyed && !stream.closed)
          stream.close(constants.NGHTTP2_NO_ERROR);
      });
    });
  if (!res.headersSent)
    res.writeHead(200, { "content-type": "application/grpc" });
  res.addTrailers({ "grpc-status": String(status) });
  if (body) res.end(body);
  else res.end();
}

export class ServerCall {
  private readonly started = Date.now();
  private readonly controller = new AbortController();
  private inputClosed?: AbortController;
  private readonly sent = Promise.withResolvers<void>();
  private readonly metrics;
  private deadline = Infinity;
  private expiration = Infinity;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private meta: OperationMeta = {};
  private admitted = false;
  private terminal = false;
  private closing = false;
  private outputBytes = 0;

  constructor(
    private readonly server: GrpcServer,
    private readonly req: Http2ServerRequest,
    private readonly res: Http2ServerResponse,
    private readonly route: GrpcRoute,
  ) {
    this.metrics = server.host.sessionMetrics;
    const finish = () => {
      clearTimeout(this.timer);
      this.written();
      this.sent.resolve();
    };
    const cancel = () => {
      if (!this.terminal) this.end(Code.Canceled, undefined, true);
      finish();
    };
    req.once("aborted", cancel);
    req.once("error", cancel);
    res.once("error", cancel);
    res.once("close", cancel);
    res.once("finish", finish);
  }

  private queued(bytes: number) {
    this.outputBytes = bytes;
    if (this.metrics) {
      this.metrics.queuedMessages++;
      this.metrics.queuedBytes += bytes;
    }
  }

  private written() {
    if (this.outputBytes && this.metrics) {
      this.metrics.queuedMessages--;
      this.metrics.queuedBytes -= this.outputBytes;
    }
    this.outputBytes = 0;
  }

  private end(status: number, body?: Uint8Array, disconnected = false) {
    if (this.terminal) return;
    this.terminal = true;
    if (status !== 0) {
      if (!this.admitted && this.metrics) this.metrics.rejected++;
      this.controller.abort();
    }
    if (this.outputBytes && !disconnected) {
      this.cancelWrite();
      return;
    }
    if (body) this.queued(body.byteLength);
    if (!disconnected) reply(this.res, status, body);
    if (body && this.closing) this.closeWriter();
  }

  withdraw() {
    if (!this.admitted || this.route.method.kind !== "unary")
      this.end(Code.Unavailable);
  }

  closeWriter() {
    this.closing = true;
    if (!this.outputBytes || this.expires - Date.now() <= writeDrainMs) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.cancelWrite(), writeDrainMs);
  }

  private cancelWrite() {
    if (!this.outputBytes || this.res.stream.closed) return;
    if (this.metrics) this.metrics.slowClosures++;
    // NO_ERROR waits for queued DATA on Bun. CANCEL discards it and closes
    // only this stream. The normal finish/close listeners release the slot.
    this.res.stream.close(constants.NGHTTP2_CANCEL);
  }

  private get expires() {
    return Math.min(this.deadline, this.expiration);
  }

  private check() {
    if (this.terminal) fail(Code.Canceled);
    if (Date.now() >= this.expires)
      fail(
        this.expiration < this.deadline
          ? Code.Unauthenticated
          : Code.DeadlineExceeded,
      );
    if (!this.admitted && !this.server.accepting()) fail(Code.Unavailable);
  }

  private arm() {
    clearTimeout(this.timer);
    this.check();
    this.timer = setTimeout(
      () => {
        if (this.terminal) this.cancelWrite();
        else
          this.end(
            this.expiration < this.deadline
              ? Code.Unauthenticated
              : Code.DeadlineExceeded,
          );
      },
      Math.max(0, this.expires - Date.now()),
    );
  }

  async run(
    handler: ConnectRouter["handlers"][number],
    key: ContextKey<ServerCall | undefined>,
  ) {
    const { req, res, route } = this;
    const { maxMetadataBytes, authenticate, maxQueuedBytes } =
      this.server.settings;
    const streaming = route.method.kind !== "unary";
    const manyInputs =
      route.method.kind === "client" || route.method.kind === "bidi";
    const manyOutputs =
      route.method.kind === "server" || route.method.kind === "bidi";
    const timeoutMs = streaming
      ? this.server.settings.streamTimeoutMs
      : this.server.settings.timeoutMs;
    try {
      this.check();
      if (rejectInvalidNodeRequest(req)) fail(Code.InvalidArgument);
      const fields = metadata(req.rawHeaders, maxMetadataBytes, timeoutMs);
      this.deadline = this.started + fields.timeoutMs;
      this.arm();
      const { credential, commandId, correlationId } = fields;
      const { signal } = this.controller;
      let principal;
      if (authenticate !== "public") {
        if (!credential) fail(Code.Unauthenticated);
        try {
          const result = await authenticate(credential, signal);
          this.check();
          const grant = snapshot(result);
          this.expiration = grant.expiresAtMs;
          principal = grant.principal;
        } catch {
          this.check();
          fail(Code.Unauthenticated);
        }
        this.arm();
      }
      this.meta = {
        signal,
        deadlineMs: this.expires,
        ...(principal && { principal }),
        ...(principal && !streaming && commandId && { commandId }),
        ...(correlationId && { correlationId }),
      };
      const validate = (bytes: Uint8Array) => {
        this.check();
        try {
          route.method.input.validateBinary?.(bytes);
        } catch {
          fail(Code.InvalidArgument);
        }
        this.check();
      };
      // Supply the already bounded frame instead of creating a second reader.
      const request = universalRequestFromNodeRequest(
        req,
        res,
        null,
        createContextValues().set(key, this),
      );
      if (manyInputs) {
        this.inputClosed = new AbortController();
        request.body = requestFrames(
          req,
          AbortSignal.any([signal, this.inputClosed.signal]),
          this.metrics,
          this.server.settings,
          validate,
        );
      } else {
        const bytes = await this.readFrame();
        validate(bytes.subarray(5));
        request.body = {
          async *[Symbol.asyncIterator]() {
            yield bytes;
          },
        };
      }
      request.signal = signal;
      // Our absolute deadline started at HEADERS, including body and authentication.
      request.header.delete("grpc-timeout");
      const response = await handler(request);
      let body: Uint8Array | undefined;
      if (response.body)
        for await (const chunk of response.body) {
          if (!manyOutputs) {
            if (body) fail(Code.Internal);
            if (streaming && chunk.length > maxQueuedBytes)
              fail(Code.ResourceExhausted);
            body = chunk;
            continue;
          }
          this.check();
          if (chunk.length > maxQueuedBytes) {
            this.end(Code.ResourceExhausted);
            break;
          }
          this.queued(chunk.length);
          try {
            await writeFrame(res, chunk, signal);
          } catch {
            this.end(Code.Unavailable);
            break;
          } finally {
            this.written();
          }
        }
      this.check();
      const status = response.trailer?.get("grpc-status");
      if (!status || (!manyOutputs && status === "0" && !body))
        fail(Code.Internal);
      // A failure in the binary parser occurs before Core sees the message.
      if (!this.admitted && status === String(Code.Internal))
        fail(Code.InvalidArgument);
      this.end(Number(status), status === "0" ? body : undefined);
    } catch (error) {
      this.end(error instanceof ConnectError ? error.code : Code.Internal);
    }
    await this.sent.promise;
  }

  private admit(message: unknown) {
    const { method } = this.route;
    this.check();
    let input;
    try {
      input = method.input.fromMessage(message);
    } catch {
      fail(Code.InvalidArgument);
    }
    this.check();
    this.admitted = true;
    return input;
  }

  stream(message: unknown) {
    const input = this.admit(message);
    return this.dispatch({
      async *[Symbol.asyncIterator]() {
        yield input;
      },
    });
  }

  private dispatch(input: AsyncIterable<unknown>) {
    return responses(
      this.server.host,
      this.route,
      input,
      this.meta,
      () => this.check(),
      (code) => this.end(code),
    );
  }

  // One dispatch owns all messages, including the empty client stream.
  duplex(messages: AsyncIterable<unknown>, halfClosed?: () => void) {
    this.check();
    this.admitted = true;
    const source = messages[Symbol.asyncIterator]();
    const input: AsyncIterableIterator<unknown> = {
      [Symbol.asyncIterator]() {
        return this;
      },
      next: async () => {
        try {
          const step = await source.next();
          this.check();
          if (step.done) {
            halfClosed?.();
            return { done: true, value: undefined };
          }
          return { done: false, value: this.admit(step.value) };
        } catch (error) {
          this.end(
            error instanceof ConnectError && error.code !== Code.Internal
              ? error.code
              : Code.InvalidArgument,
          );
          throw error;
        }
      },
      return: async () => {
        this.inputClosed?.abort();
        await source.return?.();
        return { done: true, value: undefined };
      },
    };
    return this.dispatch(input);
  }

  async aggregate(messages: AsyncIterable<unknown>) {
    let ended = false;
    let summary;
    for await (const message of this.duplex(messages, () => {
      ended = true;
    })) {
      if (!ended || summary) {
        this.end(Code.Internal);
        fail(Code.Internal);
      }
      summary = message;
    }
    if (!summary) fail(Code.Internal);
    return summary;
  }

  async invoke(message: unknown) {
    const { method, binding } = this.route;
    const input = this.admit(message);
    let value;
    try {
      value = await this.server.host.dispatch(binding.name, input, this.meta);
    } catch (error) {
      this.check();
      fail(operationStatus(error));
    }
    this.check();
    try {
      return method.output.toMessage(value);
    } catch {
      fail(Code.Internal);
    }
  }

  // At most one five-byte header and its bounded payload. Reject an excessive
  // announcement immediately, even when a peer never sends the rest of it.
  private readFrame() {
    const { req, metrics } = this;
    const { signal } = this.controller;
    const { maxMessageBytes, maxQueuedBytes } = this.server.settings;
    const budget =
      this.route.method.kind === "server" ? maxQueuedBytes : Infinity;
    if (budget < 5) fail(Code.ResourceExhausted);
    const result = Promise.withResolvers<Buffer>();
    let bytes = Buffer.alloc(5);
    let offset = 0;
    if (metrics) metrics.queuedMessages++;
    const reject = (code: Code) => {
      req.pause();
      result.reject(new ConnectError("", code));
    };
    const cancel = () => reject(Code.Canceled);
    const end = () => {
      if (offset !== bytes.length || req.rawTrailers.length)
        reject(Code.InvalidArgument);
      else result.resolve(bytes);
    };
    const data = (chunk: Buffer) => {
      let start = 0;
      if (offset < 5) {
        start = Math.min(5 - offset, chunk.length);
        bytes.set(chunk.subarray(0, start), offset);
        offset += start;
        if (metrics) metrics.queuedBytes += start;
        if (offset < 5) return;
        if (bytes[0] !== 0) return reject(Code.Unimplemented);
        const length = bytes.readUInt32BE(1);
        if (length > maxMessageBytes || length + 5 > budget)
          return reject(Code.ResourceExhausted);
        const frame = Buffer.allocUnsafe(length + 5);
        frame.set(bytes);
        bytes = frame;
      }
      if (chunk.length - start > bytes.length - offset)
        return reject(Code.InvalidArgument);
      bytes.set(chunk.subarray(start), offset);
      offset += chunk.length - start;
      if (metrics) metrics.queuedBytes += chunk.length - start;
    };
    req.once("end", end);
    signal.addEventListener("abort", cancel, { once: true });
    req.on("data", data);
    return result.promise.finally(() => {
      req.off("data", data);
      req.off("end", end);
      signal.removeEventListener("abort", cancel);
      if (metrics) {
        metrics.queuedMessages--;
        metrics.queuedBytes -= offset;
      }
    });
  }
}
