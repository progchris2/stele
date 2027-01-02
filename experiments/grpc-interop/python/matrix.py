"""Independent grpcio endpoint for one isolated matrix case."""

import asyncio
import json
import os
import signal
import sys
from pathlib import Path

import grpc
from peer import OPTIONS, REVISION, Inventory, authorize, level, pb, rpc, validate

ROLE, CASE, DIRECTORY, *ARGS = sys.argv[1:]
STELE = os.getenv("STELE_GRPC_TARGET") == "stele"
DUPLEX_MESSAGES = 64
TLS = CASE in ("tls", "unknown-ca", "wrong-name")
INITIAL = (("x-start", "accepted"),)
TRAILERS = (("x-end", "complete"),)


def read(name):
    return (Path(DIRECTORY) / name).read_bytes()


class Guard(grpc.aio.ServerInterceptor):
    """Observe the public deserializer boundary, including the calibration RPC."""

    def __init__(self):
        self.decoded = 0
        self.auth_headers = 0

    async def intercept_service(self, continuation, details):
        if any(key == "authorization" for key, _ in details.invocation_metadata):
            self.auth_headers += 1
        handler = await continuation(details)
        if details.method != "/stele.inventory.v1.Inventory/Reserve":
            return handler

        def decode(data):
            self.decoded += 1
            return handler.request_deserializer(data)

        return grpc.unary_unary_rpc_method_handler(
            handler.unary_unary,
            request_deserializer=decode,
            response_serializer=handler.response_serializer,
        )


class Service(Inventory):
    def __init__(self):
        super().__init__()
        self.stats = {"calls": 0, "mutations": 0, "cancelled": 0, "valid": True}
        self.released = asyncio.Event()

    async def start(self, context):
        self.stats["calls"] += 1
        await authorize(context)
        if CASE != "loss":
            await context.send_initial_metadata(INITIAL)
        context.set_trailing_metadata(TRAILERS)

    async def blocked(self):
        try:
            await asyncio.Event().wait()
        finally:
            self.stats["cancelled"] += 1
            self.released.set()

    async def Reserve(self, request, context):
        await self.start(context)
        if STELE and CASE in ("watch", "deadline") and request.sku == "ACK":
            await self.released.wait()
            return pb.Receipt(confirmed=False, reservation_id="released")
        receipt = await super().Reserve(request, context)
        if receipt.confirmed:
            self.stats["mutations"] += 1
            if CASE == "loss":
                print("cut", flush=True)
                await self.blocked()
        return receipt

    async def WatchStock(self, request, context):
        if STELE and CASE == "watch" and await authorize(context) != "north":
            await context.abort(grpc.StatusCode.PERMISSION_DENIED, "denied")
        await self.start(context)
        await validate(context, request)
        if CASE == "slow":
            for i in range(128):
                yield pb.StockLevel(sku="A" * 32768, available=1, revision=REVISION + i)
            return
        yield level(False)
        if CASE in ("partial", "cancel-server"):
            code = (
                grpc.StatusCode.PERMISSION_DENIED
                if CASE == "partial"
                else grpc.StatusCode.CANCELLED
            )
            await context.abort(code, "stopped", trailing_metadata=TRAILERS)
        if CASE == "watch":
            await self.sold["north"].wait()
            yield level(True)
        await self.blocked()

    async def CountStock(self, requests, context):
        await self.start(context)
        summary = await super().CountStock(requests, context)
        if CASE in ("watch", "deadline"):
            await self.released.wait()
        return summary

    async def CheckStock(self, requests, context):
        await self.start(context)
        if STELE:
            if await authorize(context) != "north":
                await context.abort(grpc.StatusCode.PERMISSION_DENIED, "denied")
            received = 0
            async for request in requests:
                # This ordering probe uses numbered SKUs instead of the
                # reference inventory's single SKU.
                if request.sku != f"A-{received}" or received >= DUPLEX_MESSAGES:
                    await context.abort(
                        grpc.StatusCode.INVALID_ARGUMENT, "out of order"
                    )
                reply = pb.StockLevel(
                    sku=request.sku, available=1, revision=REVISION + received
                )
                received += 1
                if received < DUPLEX_MESSAGES:
                    yield reply
            if received != DUPLEX_MESSAGES:
                raise RuntimeError("incomplete duplex exchange")
            # The last reply is observable only after the client half-closes.
            yield reply
            return
        received = 0
        async for message in super().CheckStock(requests, context):
            received += 1
            if received == 1:
                yield message
        if received != 2:
            raise RuntimeError("expected two queries")
        yield message


async def serve():
    guard = Guard()
    server = grpc.aio.server(
        options=OPTIONS, interceptors=[guard], maximum_concurrent_rpcs=64
    )
    service = Service()
    rpc.add_InventoryServicer_to_server(service, server)
    address = "127.0.0.1:0"
    if TLS:
        cert = read("wrong.pem" if CASE == "wrong-name" else "server.pem")
        port = server.add_secure_port(
            address, grpc.ssl_server_credentials([(read("key.pem"), cert)])
        )
    else:
        port = server.add_insecure_port(address)
    stop = asyncio.Event()
    asyncio.get_running_loop().add_signal_handler(signal.SIGTERM, stop.set)
    await server.start()
    try:
        print(port, flush=True)
        await stop.wait()
        if CASE == "loss" and service.stats["calls"]:
            try:
                await asyncio.wait_for(service.released.wait(), 2)
            except TimeoutError:
                service.stats["valid"] = False
        # Snapshot before forced shutdown so it cannot manufacture cancellation.
        result = dict(
            service.stats, decoded=guard.decoded, authHeaders=guard.auth_headers
        )
    finally:
        await server.stop(0)
    print(json.dumps(result), flush=True)


async def probe(stub):
    result = {"messages": 0, "initial": False, "trailers": False, "valid": True}
    query = pb.StockQuery(sku="A")

    def options(account="a"):
        return {
            "metadata": (("authorization", f"Bearer test-{account}"),),
            "timeout": {"deadline": 0.75, "expired": -1}.get(CASE, 5),
        }

    def reserve(account="a", quantity=1, sku="A"):
        return stub.Reserve(
            pb.ReserveRequest(sku=sku, quantity=quantity), **options(account)
        )

    def check(value):
        result["valid"] &= bool(value)

    def message(value):
        result["messages"] += 1
        check(value)

    try:
        if CASE == "count":
            lines_to_count = [2, 3, 0xFFFFFFFF] if STELE else [2, 3]
            for lines in ([], lines_to_count):
                call = stub.CountStock(**options())
                for quantity in lines:
                    await call.write(pb.CountLine(sku="A", quantity=quantity))
                await call.done_writing()
                message((await call).total == sum(lines))
        elif CASE == "duplex" and STELE:
            call = stub.CheckStock(**options())

            async def receive(i):
                message(
                    await call.read()
                    == pb.StockLevel(sku=f"A-{i}", available=1, revision=REVISION + i)
                )

            # Demand a response before sending the second query. Then run
            # independent read and write loops on the same HTTP/2 stream.
            await call.write(pb.StockQuery(sku="A-0"))
            await receive(0)

            async def write_rest():
                for i in range(1, DUPLEX_MESSAGES):
                    await call.write(pb.StockQuery(sku=f"A-{i}"))
                await call.done_writing()

            async def read_rest():
                for i in range(1, DUPLEX_MESSAGES):
                    await receive(i)
                check(await call.read() is grpc.aio.EOF)

            await asyncio.gather(write_rest(), read_rest())
        elif CASE == "duplex":
            call = stub.CheckStock(**options())
            await call.write(query)
            message(await call.read() == level(False))
            await call.write(query)
            await call.done_writing()
            message(await call.read() == level(False))
            check(await call.read() is grpc.aio.EOF)
        elif CASE in ("watch", "deadline", "partial", "cancel-server", "slow"):
            if STELE and CASE == "watch":
                denied = stub.WatchStock(query, **options("c"))
                try:
                    await denied.read()
                    result["tenantDenied"] = False
                except grpc.aio.AioRpcError as error:
                    result["tenantDenied"] = (
                        error.code() == grpc.StatusCode.PERMISSION_DENIED
                    )
                finally:
                    denied.cancel()
            call = stub.WatchStock(query, **options())
            async for item in call:
                i = result["messages"]
                if CASE == "slow":
                    message(
                        item
                        == pb.StockLevel(
                            sku="A" * 32768, available=1, revision=REVISION + i
                        )
                    )
                    if i == 0:
                        check(not (await reserve(quantity=2)).confirmed)
                    # Yield while consuming one message at a time.
                    await asyncio.sleep(0)
                else:
                    message(item == level(i == 1))
                    if CASE == "watch":
                        if i == 0:
                            a, b = await asyncio.gather(reserve(), reserve("b"))
                            check(a.confirmed != b.confirmed)
                        else:
                            check(call.cancel())
                            break
        else:
            if CASE == "oversize":
                check(not (await reserve(quantity=2)).confirmed)
                call = reserve(sku="A" * 65537)
            else:
                call = reserve()
            receipt = await call
            message(receipt.confirmed and receipt.reservation_id == "r1")
    except grpc.aio.AioRpcError as error:
        check(error.code() == await call.code())
        details = error.details().lower()
        if any(
            reason in details
            for reason in (
                "issuer",
                "certificate_verify_failed",
                "unknown ca",
                "self signed",
            )
        ):
            result["tlsFailure"] = "unknown-ca"
        if any(reason in details for reason in ("peer name", "hostname", "altnames")):
            result["tlsFailure"] = "wrong-name"
    result["status"] = (await call.code()).name
    result["initial"] = ("x-start", "accepted") in tuple(
        await call.initial_metadata() or ()
    )
    result["trailers"] = ("x-end", "complete") in tuple(
        await call.trailing_metadata() or ()
    )
    if STELE and CASE in (
        "reserve",
        "tls",
        "partial",
        "cancel-server",
        "count",
        "duplex",
    ):
        # grpcio consumes the protocol headers itself. The application sees
        # empty metadata blocks and obtains grpc-status through call.code().
        result["initial"] = await call.initial_metadata() is not None
        result["trailers"] = await call.trailing_metadata() is not None
    if CASE in ("watch", "deadline"):
        # Keep this very channel open until the server confirms the stream
        # cancellation. Use a fresh timeout independent of the original RPC.
        try:
            fresh = {**options(), "timeout": 2}
            if STELE:
                # Keep the cancellation witness independent of inbound streaming.
                reply = await stub.Reserve(
                    pb.ReserveRequest(sku="ACK", quantity=2), **fresh
                )
                result["acknowledged"] = (
                    not reply.confirmed and reply.reservation_id == "released"
                )
            else:
                witness = stub.CountStock(**fresh)
                await witness.done_writing()
                result["acknowledged"] = (await witness).total == 0
        except grpc.aio.AioRpcError:
            result["acknowledged"] = False
    print(json.dumps(result), flush=True)


async def client():
    address = f"127.0.0.1:{int(ARGS[0])}"
    # Only the sender's cap is raised in this deliberate oversize request.
    options = dict(OPTIONS)
    if CASE == "oversize":
        options["grpc.max_send_message_length"] = 131072
    if TLS:
        ca = read("unknown.pem" if CASE == "unknown-ca" else "ca.pem")
        channel = grpc.aio.secure_channel(
            address, grpc.ssl_channel_credentials(ca), options=tuple(options.items())
        )
    else:
        channel = grpc.aio.insecure_channel(address, options=tuple(options.items()))
    async with channel:
        await probe(rpc.InventoryStub(channel))


asyncio.run(serve() if ROLE == "server" else client())
