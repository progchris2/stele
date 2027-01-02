import {
  OperationHandler,
  OperationPolicy,
  type OperationBinding,
} from "stele-core";
import {
  command,
  query,
  type Command,
  type Message,
  type Query,
} from "stele-cqrs";
import { bindingOf, outputParserOf } from "../src/contract";

type Input = { sku: string };
type Narrow = Input & { amount: number };

class Reserve extends OperationHandler<Input, number> {
  async handle(input: Input) {
    return input.sku.length;
  }
}
class NarrowHandler extends OperationHandler<Narrow, number> {
  async handle(input: Narrow) {
    return input.amount;
  }
}
class NarrowPolicy extends OperationPolicy<Narrow> {
  async allows(input: Narrow) {
    return input.amount > 0;
  }
}
class Echo extends OperationHandler<string, string> {
  async handle(input: string) {
    return input;
  }
}

const spec = {
  name: "stock.reserve",
  parseInput: (raw: unknown) => ({ sku: String(raw) }),
  parseOutput: (raw: unknown) => Number(raw),
  handler: Reserve,
  access: "public" as const,
};
const reserve = command(spec);
const read = query({ ...spec, name: "stock.read" });
const echo = query({
  name: "echo",
  parseInput: String,
  parseOutput: String,
  handler: Echo,
  access: "public",
});

const messages: readonly Message[] = [reserve, read, echo];
const write: Command<Input, number> = reserve;
const lookup: Query<Input, number> = read;
const binding: OperationBinding<Input, number> = bindingOf(reserve);
const value: number = outputParserOf(read)(42);

// @ts-expect-error The input parser does not provide an amount to the handler.
command({ ...spec, handler: NarrowHandler });
// @ts-expect-error The policy must accept every parsed input too.
query({ ...spec, access: NarrowPolicy });
// @ts-expect-error The output parser declares a string, the handler returns a number.
command({ ...spec, parseOutput: String });
// @ts-expect-error The handler can return numbers other than 1.
query({ ...spec, parseOutput: () => 1 as const });
// @ts-expect-error A query cannot be executed as a command.
const wrongKind: Command<Input, number> = read;
// @ts-expect-error Callers cannot widen the set of accepted inputs.
const widened: Command<unknown, number> = reserve;
// @ts-expect-error Only the factory can produce a branded descriptor.
const forged: Message = { name: "stock.reserve", kind: "command" };
// @ts-expect-error A descriptor cannot be renamed.
reserve.name = "other";
// @ts-expect-error Input parsers must be synchronous.
query({ ...spec, parseInput: async () => ({ sku: "A" }) });
// @ts-expect-error Output parsers must be synchronous.
command({ ...spec, parseOutput: async () => 1 });
// @ts-expect-error The input parser cannot promise additional fields to a binding.
const narrowed: Query<Narrow, number> = read;
// @ts-expect-error A heterogeneous catalogue does not guarantee a specific input type.
const guessed: OperationBinding<Input, unknown> = bindingOf(messages[0]!);

class Count extends OperationHandler<unknown, number> {
  async handle() {
    return 1;
  }
}
// @ts-expect-error A thenable is asynchronous even if the handler accepts unknown.
command({ ...spec, handler: Count, parseInput: () => ({ then() {} }) });

const inline = query({
  name: "text.echo",
  parseInput: (raw) => {
    if (typeof raw !== "string") throw new TypeError();
    return raw;
  },
  parseOutput: (raw) => {
    if (typeof raw !== "string") throw new TypeError();
    return raw;
  },
  handler: Echo,
  access: "public",
});
const inferred: Query<string, string> = inline;
const inlineWrite = command({
  name: "stock.count",
  parseInput(raw) {
    return { sku: String(raw) };
  },
  parseOutput(raw) {
    return Number(raw);
  },
  handler: Count,
  access: "public",
});
const parsedWrite: Command<Input, number> = inlineWrite;
command({
  name: "stock.invalid",
  parseInput(raw) {
    return { sku: String(raw) };
  },
  parseOutput(raw) {
    return Number(raw);
  },
  // @ts-expect-error The inline input parser also excludes amount.
  handler: NarrowHandler,
  access: "public",
});
