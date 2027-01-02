import {
  operation,
  type Component,
  type OperationBinding,
  type OperationContext,
  type OperationHandler,
  type OperationPolicy,
} from "stele-core";

// Core awaits the input parser. The declared input must already be the value
// seen by the policy and handler, even when a caller bypasses TypeScript.
type Synchronous<T> = T extends { then: (...args: never[]) => unknown }
  ? never
  : T;
type Parser<T> = (raw: unknown) => Synchronous<T>;

// Method parameters are bivariant. Check concrete components against function
// properties and infer the contract from the two parsers alone.
type Handler<I, O> = OperationHandler<I, O> & {
  handle: (input: I, ctx: OperationContext) => Promise<O>;
};
type Policy<I> = OperationPolicy<I> & {
  allows: (input: I, ctx: OperationContext) => Promise<boolean>;
};

export type Spec<I, O> = {
  name: string;
  parseInput: Parser<I>;
  parseOutput: Parser<O>;
  handler: Component<Handler<NoInfer<I>, NoInfer<O>>>;
  access: "public" | Component<Policy<NoInfer<I>>>;
};

declare const types: unique symbol;
type Kind = "command" | "query";
// The caller supplies I and the binding describes the parsed I. Keep it
// invariant on typed descriptors. No input is safe for an arbitrary entry.
type Descriptor<K extends Kind, I, O, Input = I> = {
  readonly name: string;
  readonly kind: K;
  readonly [types]: (input: Input) => readonly [I, O];
};
export type Command<I, O> = Descriptor<"command", I, O>;
export type Query<I, O> = Descriptor<"query", I, O>;
type Entry<I, O> = Descriptor<Kind, I, O, never>;
export type Message = Entry<unknown, unknown>;

type Declaration<I, O> = {
  readonly binding: OperationBinding<I, O>;
  readonly parseOutput: (raw: unknown) => O;
};
const declarations = new WeakMap<Message, Declaration<unknown, unknown>>();

function synchronous<T>(parse: Parser<T>): (raw: unknown) => T {
  return (raw) => {
    const value = parse(raw);
    if (
      value !== null &&
      (typeof value === "object" || typeof value === "function") &&
      "then" in value &&
      typeof value.then === "function"
    ) {
      // An untyped async parser can also return a rejected promise.
      void Promise.resolve(value).catch(() => {});
      throw new TypeError("Expected a synchronous parser");
    }
    return value;
  };
}

function declare<K extends Kind, I, O>(
  kind: K,
  { name, parseInput, parseOutput, handler, access }: Spec<I, O>,
): Descriptor<K, I, O> {
  if (typeof name !== "string" || !name || name !== name.trim())
    throw new TypeError("Invalid message name");
  if (typeof parseInput !== "function")
    throw new TypeError("Expected parseInput");
  if (typeof parseOutput !== "function")
    throw new TypeError("Expected parseOutput");
  if (typeof handler !== "function") throw new TypeError("Expected a handler");
  if (access !== "public" && typeof access !== "function")
    throw new TypeError("Expected explicit access");

  const message = Object.freeze({ kind, name }) as Descriptor<K, I, O>;
  declarations.set(message, {
    binding: operation<I, O>({
      name,
      parse: synchronous(parseInput),
      handler,
      access,
    }),
    parseOutput: synchronous(parseOutput),
  });
  return message;
}

// Contextually typed inline parsers are inferred after the initial handler
// check. No input is safe to supply until that inference has completed.
export function command<I = never, O = unknown>(
  spec: Spec<I, O>,
): Command<I, O> {
  return declare("command", spec);
}

export function query<I = never, O = unknown>(spec: Spec<I, O>): Query<I, O> {
  return declare("query", spec);
}

function declarationOf<I, O>(message: Entry<I, O>): Declaration<I, O> {
  const declaration = declarations.get(message);
  if (!declaration) throw new TypeError("Expected an original CQRS descriptor");
  // Only declare() pairs a descriptor with the binding and parser of its types.
  return declaration as Declaration<I, O>;
}

export function bindingOf<I, O>(message: Entry<I, O>): OperationBinding<I, O> {
  return declarationOf(message).binding;
}

export function outputParserOf<I, O>(
  message: Command<I, O> | Query<I, O>,
): (raw: unknown) => O {
  return declarationOf(message).parseOutput;
}
