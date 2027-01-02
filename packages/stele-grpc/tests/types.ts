import type { OperationBinding, StreamBinding } from "stele-core";
import {
  bidi,
  clientStream,
  rpcMethod,
  serverStream,
  unary,
  type RpcMethod,
} from "stele-grpc";
import type { GrpcClient } from "stele-grpc/client";
import { checkStock } from "../examples/check-stock";
import {
  countStock,
  type CountLine,
  type CountSummary,
} from "../examples/count-stock";
import { Inventory } from "../examples/generated/inventory_pb";
import { reserve, type Reservation, type Receipt } from "../examples/inventory";
import {
  watchStock,
  type StockQuery,
  type StockLevel,
} from "../examples/watch-stock";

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

declare const watch: StreamBinding<StockQuery, StockLevel>;
declare const narrowQuery: StreamBinding<
  StockQuery & { tenant: string },
  StockLevel
>;
declare const wrongLevel: StreamBinding<StockQuery, { revision: number }>;
declare const unaryWatch: OperationBinding<StockQuery, StockLevel>;
declare const streamingReserve: StreamBinding<Reservation, Receipt>;
serverStream(watchStock, watch);
// @ts-expect-error The input cannot provide a required tenant.
serverStream(watchStock, narrowQuery);
// @ts-expect-error The output must match the generated domain codec.
serverStream(watchStock, wrongLevel);
// @ts-expect-error Streaming bindings cannot be routed as unary, even if the types match.
unary(reserve, streamingReserve);
// @ts-expect-error A unary binding cannot handle a stream.
serverStream(watchStock, unaryWatch);
// @ts-expect-error The generated Reserve descriptor is unary.
serverStream(reserve, streamingReserve);

declare const count: StreamBinding<CountLine, CountSummary>;
declare const narrowLine: StreamBinding<
  CountLine & { owner: string },
  CountSummary
>;
declare const lossyTotal: StreamBinding<CountLine, { total: number }>;
declare const grpcClient: GrpcClient;
declare const lines: AsyncIterable<CountLine>;
declare const queries: AsyncIterable<StockQuery>;
clientStream(countStock, count);
bidi(checkStock, watch);
const summary: Promise<CountSummary> = grpcClient.clientStream(
  countStock,
  lines,
);
const replies: AsyncIterable<StockLevel> =
  grpcClient.bidi(checkStock).responses;
// @ts-expect-error A checked query cannot require an undeclared principal.
bidi(checkStock, narrowQuery);
// @ts-expect-error The response must match StockLevel.
bidi(checkStock, wrongLevel);
// @ts-expect-error A client stream cannot have a narrower message policy.
clientStream(countStock, narrowLine);
// @ts-expect-error Totals are unsigned 64-bit integers.
clientStream(countStock, lossyTotal);
// @ts-expect-error Streaming cardinalities are distinct even with identical messages.
bidi(watchStock, watch);
// @ts-expect-error A unary handler cannot receive a stream of CountLine.
clientStream(countStock, valid);
// @ts-expect-error Stock queries carry no quantity.
grpcClient.clientStream(countStock, queries);
// @ts-expect-error A client stream cannot be driven in duplex.
grpcClient.bidi(countStock);
// @ts-expect-error The generated query fixes the input type.
grpcClient.bidi(checkStock).send({ sku: 1 });
