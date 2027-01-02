import {
  create,
  fromBinary,
  isMessage,
  toBinary,
  type DescMessage,
  type MessageInitShape,
  type MessageShape,
} from "@bufbuild/protobuf";

export type RpcCodec<T, S extends DescMessage = DescMessage> = Readonly<{
  schema: S;
  parse(raw: unknown): T;
  fromMessage(message: unknown): T;
  toMessage(value: T): MessageShape<S>;
  validateBinary?(bytes: Uint8Array): void;
  decode(bytes: Uint8Array): T;
  encode(value: T): Uint8Array;
}>;

/** Both directions pass through the same domain validator. */
export function messageCodec<S extends DescMessage, T>(
  schema: S,
  conversions: {
    parse(raw: unknown): T;
    fromMessage(message: MessageShape<S>): unknown;
    toMessage(value: T): MessageInitShape<S>;
    validateBinary?(bytes: Uint8Array): void;
  },
): RpcCodec<T, S> {
  const { parse, fromMessage, toMessage, validateBinary } = conversions;
  if (
    schema.kind !== "message" ||
    [parse, fromMessage, toMessage].some((fn) => typeof fn !== "function")
  )
    throw new TypeError("Invalid gRPC message codec");
  function read(message: unknown) {
    if (!isMessage(message, schema))
      throw new TypeError("Unexpected gRPC message type");
    return parse(fromMessage(message));
  }
  function write(value: T) {
    return create(schema, toMessage(parse(value)));
  }
  return Object.freeze({
    schema,
    parse,
    fromMessage: read,
    toMessage: write,
    ...(validateBinary && { validateBinary }),
    decode(bytes: Uint8Array) {
      validateBinary?.(bytes);
      return read(fromBinary(schema, bytes));
    },
    encode: (value: T) => toBinary(schema, write(value)),
  });
}
