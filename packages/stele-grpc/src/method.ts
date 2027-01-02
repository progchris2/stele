import type { DescMethod } from "@bufbuild/protobuf";
import type { OperationBinding } from "stele-core";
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

export type GrpcRoute = Readonly<{
  method: RpcMethod<unknown, unknown, "unary">;
  binding: OperationBinding;
}>;

export function checkUnary(method: GrpcRoute["method"]) {
  const { descriptor, path, kind, input, output } = method;
  if (
    kind !== "unary" ||
    descriptor.methodKind !== "unary" ||
    descriptor.parent.method[descriptor.localName] !== descriptor ||
    path !== `/${descriptor.parent.typeName}/${descriptor.name}` ||
    input.schema !== descriptor.input ||
    output.schema !== descriptor.output
  )
    throw new TypeError("Expected a matching unary gRPC method");
}

export function unary<I, O>(
  method: RpcMethod<NoInfer<I>, O, "unary">,
  binding: OperationBinding<I, NoInfer<O>>,
): GrpcRoute {
  checkUnary(method);
  return Object.freeze({ method, binding });
}

export function indexRoutes(
  routes: readonly GrpcRoute[],
): ReadonlyMap<string, GrpcRoute> {
  const index = new Map<string, GrpcRoute>();
  for (const route of routes) {
    checkUnary(route.method);
    const { path } = route.method;
    if (index.has(path)) throw new TypeError(`Duplicate gRPC path ${path}`);
    index.set(path, route);
  }
  return index;
}
