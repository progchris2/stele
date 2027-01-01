import { createProtocol, isLoopback } from "./protocol";

type Synchronous<T> = T extends { then: (...args: never[]) => unknown }
  ? never
  : T;

export interface Datagram<I> {
  name: string;
  parseInput(raw: unknown): Synchronous<I>;
}

export interface UdpClientOptions {
  port: number;
  hostname?: string;
  maxDatagramBytes?: number;
}

export interface UdpSendOptions {
  signal?: AbortSignal;
  proof?: string;
}

export interface UdpClient {
  send<I>(
    message: Datagram<I>,
    input: NoInfer<I>,
    options?: UdpSendOptions,
  ): Promise<void>;
  close(): Promise<void>;
}

export class UdpError extends Error {
  constructor(
    readonly code: "invalid" | "cancelled" | "overloaded" | "unavailable",
  ) {
    super(`UDP ${code}`);
    this.name = "UdpError";
  }
}

function synchronous(value: unknown) {
  if (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    "then" in value &&
    typeof value.then === "function"
  ) {
    // Observe rejections without waiting for an asynchronous validator.
    void Promise.resolve(value).catch(() => {});
    throw new UdpError("invalid");
  }
  return value;
}

function checkOptions(options: unknown, allowed: readonly string[]) {
  if (!options || typeof options !== "object") throw new UdpError("invalid");
  const proto = Object.getPrototypeOf(options);
  if (
    (proto !== Object.prototype && proto !== null) ||
    Array.isArray(options) ||
    Reflect.ownKeys(options).some(
      (key) => typeof key !== "string" || !allowed.includes(key),
    )
  )
    throw new UdpError("invalid");
}

function configure(options: UdpClientOptions) {
  try {
    checkOptions(options, ["hostname", "port", "maxDatagramBytes"]);
    const { hostname = "127.0.0.1", port } = options;
    if (
      !isLoopback(hostname) ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535
    )
      throw new UdpError("invalid");
    return { connect: { hostname, port }, protocol: createProtocol(options) };
  } catch {
    throw new UdpError("invalid");
  }
}

export async function openUdp(options: UdpClientOptions): Promise<UdpClient> {
  const { connect, protocol } = configure(options);
  let socket: Bun.udp.ConnectedSocket<"buffer">;
  try {
    socket = await Bun.udpSocket({
      hostname: connect.hostname === "::1" ? "::1" : "127.0.0.1",
      port: 0,
      connect,
      socket: {
        error() {
          // A later UDP error cannot be attributed to an individual send.
        },
      },
    });
  } catch {
    throw new UdpError("unavailable");
  }

  if (socket.closed) throw new UdpError("unavailable");
  let closing = false;
  let released = false;
  function check(signal?: AbortSignal) {
    if (closing || socket.closed) throw new UdpError("unavailable");
    let aborted: boolean | undefined;
    try {
      aborted = signal?.aborted;
    } catch {
      throw new UdpError("invalid");
    }
    if (aborted) throw new UdpError("cancelled");
  }

  return {
    async send<I>(
      message: Datagram<I>,
      input: NoInfer<I>,
      options: UdpSendOptions = {},
    ) {
      check();
      let signal: AbortSignal | undefined;
      let proof: string | undefined;
      try {
        checkOptions(options, ["signal", "proof"]);
        ({ signal, proof } = options);
        if (signal !== undefined && !(signal instanceof AbortSignal))
          throw new UdpError("invalid");
      } catch {
        throw new UdpError("invalid");
      }
      check(signal);
      let body: Uint8Array;
      try {
        body = protocol.encode({
          v: 1,
          type: "datagram",
          operation: message.name,
          input: synchronous(message.parseInput(input)),
          ...(proof !== undefined && { proof }),
        });
      } catch {
        throw new UdpError("invalid");
      }
      // A synchronous validator can close this client or abort the signal.
      check(signal);
      let accepted: boolean;
      try {
        accepted = socket.send(body);
      } catch {
        throw new UdpError("unavailable");
      }
      if (!accepted) throw new UdpError("overloaded");
    },
    async close() {
      if (released) return;
      closing = true;
      try {
        if (!socket.closed) socket.close();
        released = true;
      } catch {
        throw new UdpError("unavailable");
      }
    },
  };
}
