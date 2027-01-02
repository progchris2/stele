import type { Http2ServerRequest, Http2ServerResponse } from "node:http2";
import { Code } from "@connectrpc/connect";
import type { Message } from "@bufbuild/protobuf";
import type { OperationMeta, TransportHost } from "stele-core";
import type { GrpcRoute } from "./method";
import { fail, operationStatus } from "./status";

type Step =
  | { message: Message; written: PromiseWithResolvers<void> }
  | { status: number };

// Connect pulls a single output at a time. Core's send() completes only when
// the HTTP/2 writer asks for the next frame, after flushing the previous one.
export async function* responses(
  host: TransportHost,
  route: GrpcRoute,
  input: AsyncIterable<unknown>,
  meta: OperationMeta,
  check: () => void,
  end: (code: Code) => void,
) {
  let next = Promise.withResolvers<Step>();
  const dispatch = host.dispatchStream!(
    route.binding.name,
    {
      input,
      async send(output) {
        check();
        let message;
        try {
          message = route.method.output.toMessage(output);
        } catch {
          end(Code.Internal);
          fail(Code.Internal);
        }
        check();
        const written = Promise.withResolvers<void>();
        const abort = () => written.reject(new Error("gRPC write closed"));
        // Connect may abandon its output iterator during serialization. Abort
        // the rendezvous even when it never requests another message.
        meta.signal?.addEventListener("abort", abort, { once: true });
        try {
          next.resolve({ message, written });
          await written.promise;
        } finally {
          meta.signal?.removeEventListener("abort", abort);
        }
      },
    },
    meta,
  );
  void dispatch.then(
    () => next.resolve({ status: 0 }),
    (error) => next.resolve({ status: operationStatus(error) }),
  );
  while (true) {
    const item = await next.promise;
    if ("status" in item) {
      check();
      if (item.status) fail(item.status);
      return;
    }
    check();
    yield item.message;
    next = Promise.withResolvers<Step>();
    item.written.resolve();
  }
}

export function writeFrame(
  res: Http2ServerResponse,
  frame: Uint8Array,
  signal: AbortSignal,
) {
  if (!res.headersSent)
    res.writeHead(200, { "content-type": "application/grpc" });
  const result = Promise.withResolvers<void>();
  const abort = () => result.reject(new Error("gRPC write cancelled"));
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) abort();
  else {
    try {
      res.write(frame, (error?: Error | null) => {
        if (error) result.reject(error);
        else result.resolve();
      });
    } catch (error) {
      result.reject(error);
    }
  }
  return result.promise.finally(() =>
    signal.removeEventListener("abort", abort),
  );
}

// Pull only the bytes needed for the current envelope. Joined DATA stays in
// the HTTP/2 readable buffer until Core asks for the next authorized message.
export async function* requestFrames(
  req: Http2ServerRequest,
  signal: AbortSignal,
  metrics: TransportHost["sessionMetrics"],
  limits: { maxMessageBytes: number; maxQueuedBytes: number },
  validate: (bytes: Uint8Array) => void,
  halfClose: () => void,
) {
  while (true) {
    let frame = Buffer.alloc(5);
    let offset = 0;
    try {
      while (offset < frame.length) {
        if (signal.aborted) return;
        const chunk = req.read(
          Math.min(req.readableLength || 1, frame.length - offset),
        ) as Buffer | null;
        if (chunk === null) {
          if (req.readableEnded) {
            if (
              req.aborted ||
              !req.complete ||
              offset ||
              req.rawTrailers.length
            )
              fail(Code.InvalidArgument);
            // Returning an iterator also settles next() with done. Only EOF
            // on a complete, validated HTTP/2 body is a peer half-close.
            halfClose();
            return;
          }
          await new Promise<void>((resolve) => {
            const wake = () => {
              req.off("readable", wake);
              req.off("end", wake);
              signal.removeEventListener("abort", wake);
              resolve();
            };
            req.once("readable", wake);
            req.once("end", wake);
            signal.addEventListener("abort", wake, { once: true });
          });
          continue;
        }
        // An empty stream needs no prefix. Reserve it on the first byte,
        // before charging any partial frame to the queue.
        if (!offset) {
          if (limits.maxQueuedBytes < 5) fail(Code.ResourceExhausted);
          if (metrics) metrics.queuedMessages++;
        }
        frame.set(chunk, offset);
        offset += chunk.length;
        if (metrics) metrics.queuedBytes += chunk.length;
        if (offset === 5 && frame.length === 5) {
          if (frame[0] !== 0) fail(Code.Unimplemented);
          const length = frame.readUInt32BE(1);
          if (
            length > limits.maxMessageBytes ||
            length + 5 > limits.maxQueuedBytes
          )
            fail(Code.ResourceExhausted);
          const bytes = Buffer.allocUnsafe(length + 5);
          bytes.set(frame);
          frame = bytes;
        }
      }
      validate(frame.subarray(5));
    } finally {
      if (metrics && offset) {
        metrics.queuedMessages--;
        metrics.queuedBytes -= offset;
      }
    }
    yield frame;
  }
}
