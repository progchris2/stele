import type { OperationBinding } from "stele-core";
import { rpcMethod, unary, type RpcMethod } from "stele-grpc";
import { reserve, type Reservation, type Receipt } from "../examples/inventory";
import { Inventory } from "../examples/generated/inventory_pb";

declare const valid: OperationBinding<Reservation, Receipt>;
declare const wrongInput: OperationBinding<{ sku: number }, Receipt>;
declare const wrongOutput: OperationBinding<Reservation, string>;
declare const stream: RpcMethod<Reservation, Receipt, "server">;
unary(reserve, valid);
// @ts-expect-error The operation must consume the request declared by the method.
unary(reserve, wrongInput);
// @ts-expect-error The operation must produce a valid receipt.
unary(reserve, wrongOutput);
// @ts-expect-error Streaming methods cannot be bound as unary.
unary(stream, valid);
// @ts-expect-error The request codec has to match the generated schema.
rpcMethod(Inventory.method.reserve, reserve.output, reserve.output);
// @ts-expect-error The response codec has to match the generated schema.
rpcMethod(Inventory.method.reserve, reserve.input, reserve.input);
declare const narrower: OperationBinding<
  Reservation & { tenant: string },
  Receipt
>;
// @ts-expect-error The decoded request cannot supply a required extra field.
unary(reserve, narrower);
