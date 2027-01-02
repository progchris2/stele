import type { DescMethod } from "@bufbuild/protobuf";
import type { OperationBinding, StreamBinding } from "stele-core";
import type { RpcCodec } from "./codec";

const kinds = {
  unary: "unary",
  server_streaming: "server",
  client_streaming: "client",
  bidi_streaming: "bidi",
} as const;

export type RpcKind = (typeof kinds)[DescMethod["methodKind"]];
type Descriptor<K extends RpcKind> = DescMethod & {
  readonly methodKind: {
    [M in keyof typeof kinds]: (typeof kinds)[M] extends K ? M : never;
  }[keyof typeof kinds];
};

export type RpcMethod<I, O, K extends RpcKind> = Readonly<{
  path: string;
  kind: K;
  descriptor: Descriptor<K>;
  input: RpcCodec<I>;
  output: RpcCodec<O>;
}>;

export function rpcMethod<D extends DescMethod, I, O>(
  descriptor: D,
  input: RpcCodec<I, NoInfer<D["input"]>>,
  output: RpcCodec<O, NoInfer<D["output"]>>,
) {
  const { parent, name, localName, methodKind } = descriptor;
  if (
    descriptor.kind !== "rpc" ||
    parent.method[localName] !== descriptor ||
    !Object.hasOwn(kinds, methodKind) ||
    input.schema !== descriptor.input ||
    output.schema !== descriptor.output
  )
    throw new TypeError("Mismatched gRPC method or message codec");
  return Object.freeze({
    path: `/${parent.typeName}/${name}`,
    kind: kinds[methodKind as D["methodKind"]],
    descriptor,
    input,
    output,
  });
}

type UnaryBinding<I = unknown, O = unknown> = OperationBinding<I, O> & {
  readonly stream?: never;
};

export type GrpcRoute =
  | Readonly<{
      method: RpcMethod<unknown, unknown, "unary">;
      binding: UnaryBinding;
    }>
  | Readonly<{
      method: RpcMethod<unknown, unknown, "server">;
      binding: StreamBinding;
    }>;

export function checkMethod(
  method: RpcMethod<unknown, unknown, "unary" | "server">,
  expected: "unary" | "server",
) {
  const { descriptor, path, kind, input, output } = method;
  if (
    kind !== expected ||
    descriptor.methodKind !==
      (expected === "unary" ? "unary" : "server_streaming") ||
    descriptor.parent.method[descriptor.localName] !== descriptor ||
    path !== `/${descriptor.parent.typeName}/${descriptor.name}` ||
    input.schema !== descriptor.input ||
    output.schema !== descriptor.output
  )
    throw new TypeError(`Expected a matching ${expected} gRPC method`);
}

export function unary<I, O>(
  method: RpcMethod<NoInfer<I>, O, "unary">,
  binding: UnaryBinding<I, NoInfer<O>>,
) {
  checkMethod(method, "unary");
  if ("stream" in binding) throw new TypeError("Expected a unary binding");
  return Object.freeze({ method, binding });
}

export function serverStream<I, O>(
  method: RpcMethod<NoInfer<I>, O, "server">,
  binding: StreamBinding<I, NoInfer<O>>,
) {
  checkMethod(method, "server");
  if (binding.stream !== true)
    throw new TypeError("Expected a streaming binding");
  return Object.freeze({ method, binding });
}

export function indexRoutes(
  routes: readonly GrpcRoute[],
): ReadonlyMap<string, GrpcRoute> {
  const index = new Map<string, GrpcRoute>();
  for (const declaration of routes) {
    const route = Object.freeze({ ...declaration });
    const { method, binding } = route;
    checkMethod(method, binding.stream === true ? "server" : "unary");
    const { path } = method;
    if (index.has(path)) throw new TypeError(`Duplicate gRPC path ${path}`);
    index.set(path, route);
  }
  return index;
}
