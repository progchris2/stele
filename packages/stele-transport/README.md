# stele-transport

Private experimental package for Bun 1.4.2 and the local `stele-core` 1.3.0 candidate. Use the workspace or local archives of both packages. The minimum compatible published Core version still needs verification before release.

`defineTransport` from `stele-transport` validates and copies a declaration. Core validates the registered operations, dependencies, extension compatibility and endpoint conflicts when compiling the application.

`unaryHarness` and `sessionHarness` from `stele-transport/testing` each expose a `definition` for the application's `transports` array and a typed `client`. Configure a trusted test principal at construction. After `await app.start()`, use `await unary.client.call(input)` or `const session = sessions.client.connect()` followed by `await session.send(input)`. Both clients dispatch through Core on every call and validate the result with your `parseResponse` function.

Call options accept `commandId`, `correlationId`, `deadlineMs` (absolute Unix milliseconds) and `signal`. A command ID requires a principal. This phase propagates the ID without deduplication or retries.

Close a session with `await session.close()`. Closing prevents further sends. Stop the application with `await app.stop()` before reusing a harness in another application. Reconnect after a restart.
