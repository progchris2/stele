import type { Http2ServerResponse } from "node:http2";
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
  input: unknown,
  meta: OperationMeta,
  check: () => void,
  end: (code: Code) => void,
) {
  let next = Promise.withResolvers<Step>();
  const dispatch = host.dispatchStream!(
    route.binding.name,
    {
      input: {
        async *[Symbol.asyncIterator]() {
          yield input;
        },
      },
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
