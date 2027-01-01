import type { TcpClient, TcpMethod } from "stele-tcp/client";

declare const client: TcpClient;
declare const reserve: TcpMethod<{ item: string }, { confirmed: boolean }>;

const receipt: Promise<{ confirmed: boolean }> = client.call(
  reserve,
  { item: "A" },
  { commandId: "reserve-A" },
);
void receipt;
// @ts-expect-error The input type comes only from the method.
void client.call(reserve, { item: 1 });
// @ts-expect-error A number cannot widen the typed method's string input.
void client.call({ name: "echo", parseInput: String, parseOutput: String }, 1);
// @ts-expect-error The result comes from parseOutput.
const invalid: Promise<string> = client.call(reserve, { item: "A" });
void invalid;

const asyncInput: TcpMethod<Promise<string>, string> = {
  name: "echo",
  // @ts-expect-error Input parsers must be synchronous.
  parseInput: async () => "value",
  parseOutput: String,
};
void asyncInput;
const asyncOutput = {
  name: "echo",
  parseInput: String,
  parseOutput: async () => "value",
};
// @ts-expect-error Output parsers must be synchronous even for inferred contracts.
void client.call(asyncOutput, "value");
