"""Independent, loopback-only Inventory implementation and conformance client."""

import argparse
import asyncio
import json
import signal

import grpc
from stele.inventory.v1 import inventory_pb2 as pb
from stele.inventory.v1 import inventory_pb2_grpc as rpc

REVISION = 9_007_199_254_740_993
OPTIONS = (
    ("grpc.enable_retries", 0),
    ("grpc.max_send_message_length", 65_536),
    ("grpc.max_receive_message_length", 65_536),
    ("grpc.max_metadata_size", 8_192),
)
# Local fixtures only. Two accounts share the last unit in the north tenant.
ACCOUNTS = {
    "Bearer test-a": "north",
    "Bearer test-b": "north",
    "Bearer test-c": "south",
}


async def authorize(context):
    metadata = {}
    for key, value in context.invocation_metadata():
        if key in {"user-agent", "accept-encoding"} or key.startswith("grpc-"):
            continue
        if key in metadata or key not in {
            "authorization",
            "x-correlation-id",
            "x-command-id",
        }:
            await context.abort(grpc.StatusCode.INVALID_ARGUMENT, "invalid metadata")
        metadata[key] = value
    tenant = ACCOUNTS.get(metadata.get("authorization"))
    if tenant is None:
        await context.abort(grpc.StatusCode.UNAUTHENTICATED, "invalid credential")
    return tenant


async def validate(context, request):
    if not request.sku or getattr(request, "quantity", 1) <= 0:
        await context.abort(grpc.StatusCode.INVALID_ARGUMENT, "invalid input")
    if request.sku != "A":
        await context.abort(grpc.StatusCode.PERMISSION_DENIED, "access denied")


def level(sold):
    return pb.StockLevel(
        sku="A", available=int(not sold), revision=REVISION + int(sold)
    )


class Inventory(rpc.InventoryServicer):
    def __init__(self):
        self.sold = {tenant: asyncio.Event() for tenant in set(ACCOUNTS.values())}

    async def Reserve(self, request, context):
        sold = self.sold[await authorize(context)]
        await validate(context, request)
        if sold.is_set() or request.quantity > 1:
            return pb.Receipt(confirmed=False)
        sold.set()
        return pb.Receipt(confirmed=True, reservation_id="r1")

    async def WatchStock(self, request, context):
        sold = self.sold[await authorize(context)]
        await validate(context, request)
        initial = sold.is_set()
        yield level(initial)
        if not initial:
            await sold.wait()
            yield level(True)
        # One unit per tenant, so there can be no further changes.
        await asyncio.Event().wait()

    async def CountStock(self, requests, context):
        await authorize(context)
        total = 0
        async for line in requests:
            await validate(context, line)
            total += line.quantity
            if total >= 2**64:
                await context.abort(
                    grpc.StatusCode.INVALID_ARGUMENT, "quantity overflow"
                )
        return pb.CountSummary(total=total)

    async def CheckStock(self, requests, context):
        sold = self.sold[await authorize(context)]
        async for query in requests:
            await validate(context, query)
            yield level(sold.is_set())


async def serve():
    server = grpc.aio.server(options=OPTIONS, maximum_concurrent_rpcs=64)
    rpc.add_InventoryServicer_to_server(Inventory(), server)
    port = server.add_insecure_port("127.0.0.1:0")
    stop = asyncio.Event()
    asyncio.get_running_loop().add_signal_handler(signal.SIGTERM, stop.set)
    await server.start()
    try:
        print(port, flush=True)
        await stop.wait()
    finally:
        await server.stop(0)


def require(condition, mode):
    if not condition:
        raise RuntimeError(f"{mode} conformance failure")


async def probe(stub):
    def options(account="a"):
        return {
            "metadata": (("authorization", f"Bearer test-{account}"),),
            "timeout": 5,
        }

    query = pb.StockQuery(sku="A")
    initial = pb.StockLevel(sku="A", available=1, revision=9_007_199_254_740_993)
    changed = pb.StockLevel(sku="A", available=0, revision=9_007_199_254_740_994)
    watch = stub.WatchStock(query, **options())
    try:
        require(await watch.read() == initial, "WatchStock initial")
        request = pb.ReserveRequest(sku="A", quantity=1)
        first = stub.Reserve(request, **options())
        second = stub.Reserve(request, **options("b"))
        receipts = await asyncio.gather(first, second)
        require(sum(receipt.confirmed for receipt in receipts) == 1, "Reserve")
        require(await watch.read() == changed, "WatchStock change")
    finally:
        watch.cancel()
    require(await watch.code() == grpc.StatusCode.CANCELLED, "WatchStock cancellation")

    for quantities, total in (([], 0), ([2, 3], 5)):
        count = stub.CountStock(**options())
        for quantity in quantities:
            await count.write(pb.CountLine(sku="A", quantity=quantity))
        await count.done_writing()
        require((await count).total == total, "CountStock")

    check = stub.CheckStock(**options("c"))
    await check.write(query)
    require(await check.read() == initial, "CheckStock before second write")
    await check.write(query)
    await check.done_writing()
    require(await check.read() == initial, "CheckStock after half-close")
    require(await check.read() is grpc.aio.EOF, "CheckStock final status")
    return {
        "Reserve": (await first.code()).name,
        "WatchStock": (await watch.code()).name,
        "CountStock": (await count.code()).name,
        "CheckStock": (await check.code()).name,
    }


async def client(port):
    async with grpc.aio.insecure_channel(
        f"127.0.0.1:{port}", options=OPTIONS
    ) as channel:
        try:
            report = await probe(rpc.InventoryStub(channel))
        except grpc.aio.AioRpcError as error:
            raise SystemExit(f"Reference RPC failed ({error.code().name})") from None
        print(json.dumps(report))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    roles = parser.add_subparsers(dest="role", required=True)
    roles.add_parser("server")
    roles.add_parser("client").add_argument("port", type=int)
    args = parser.parse_args()
    asyncio.run(serve() if args.role == "server" else client(args.port))
