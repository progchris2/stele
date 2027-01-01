import type { Datagram, UdpClient } from "stele-udp/client";

declare const client: UdpClient;
declare const reading: Datagram<{ value: number }>;

const accepted: Promise<void> = client.send(
  reading,
  { value: 1 },
  { proof: "key" },
);
void accepted;
// @ts-expect-error The input comes from the contract alone.
void client.send(reading, { value: "1" });
// @ts-expect-error An inline contract cannot widen to match the supplied input.
void client.send({ name: "echo", parseInput: String }, 1);
// @ts-expect-error UDP has no command identifier.
void client.send(reading, { value: 1 }, { commandId: "a" });
// @ts-expect-error Asynchronous validators cannot validate before sending.
void client.send({ name: "echo", parseInput: async () => "ok" }, "ok");
const asyncInput: Datagram<Promise<string>> = {
  name: "echo",
  // @ts-expect-error Explicit contracts also require synchronous validation.
  parseInput: async () => "ok",
};
void asyncInput;
