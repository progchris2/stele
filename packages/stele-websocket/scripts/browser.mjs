import assert from "node:assert/strict";
import { createConnection, createServer } from "node:net";
import { once } from "node:events";
import { join } from "node:path";
import { chromium } from "playwright";
import { reservationDemo } from "stele-websocket/examples/reservation";
import { bounded, fixture } from "./load.ts";

// Playwright serializes these functions into the page. Only the Bun client
// sets credentials explicitly. Chromium supplies the origin and HttpOnly cookie.
async function refused({ url, cookie, origin }) {
  const ws = cookie
    ? new WebSocket(url, { headers: { Cookie: cookie, Origin: origin } })
    : new WebSocket(url);
  return new Promise((resolve) => {
    ws.onopen = () => {
      ws.close();
      resolve(false);
    };
    ws.onerror = () => resolve(true);
  });
}

async function reservation(
  { origin, clientPath, contractPath, bun },
  controls = globalThis,
) {
  const { connect, SocketError } = await import(clientPath);
  const { parseAvailability, reserve } = await import(contractPath);
  const url = new URL("/ws", origin);
  url.protocol = "ws:";
  let cookie;
  const post = (path, body) =>
    fetch(origin + path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(bun && { Origin: origin, Cookie: cookie ?? "" }),
      },
      body: JSON.stringify(body),
    });
  const login = await post("/session", { user: "alice" });
  if (login.status !== 204) throw new Error("Login failed");
  if (bun) cookie = login.headers.get("set-cookie").split(";")[0];
  else if (document.cookie.includes("reservation="))
    throw new Error("Exposed session cookie");

  const closed = Promise.withResolvers();
  const client = await connect(url, {
    createSocket(url) {
      const ws = bun
        ? new WebSocket(url, { headers: { Cookie: cookie, Origin: origin } })
        : new WebSocket(url);
      ws.addEventListener("close", (event) => closed.resolve(event.code));
      return ws;
    },
  });
  const errors = [];
  const events = [];
  const input = { sku: "A" };
  async function expectError(operation) {
    try {
      await operation();
    } catch (error) {
      if (!(error instanceof SocketError)) throw error;
      errors.push(error.code);
      return;
    }
    throw new Error("Unexpected admission");
  }
  try {
    if (!(await controls.thirdParty(cookie)))
      throw new Error("Accepted foreign origin");
    await client.subscribe("availability", parseAvailability, (value) =>
      events.push(value),
    );
    const receipt = await client.call(reserve, input, { commandId: "order-1" });
    const http = await post("/reservations", input);
    if (!http.ok) throw new Error("HTTP reservation failed");
    const sold = reserve.parseOutput(await http.json());
    const again = await client.call(reserve, input, { commandId: "order-2" });
    await controls.revoke();
    await expectError(() =>
      client.call(reserve, input, { commandId: "revoked" }),
    );
    const denied = await post("/reservations", input);
    await expectError(() =>
      connect(
        url,
        bun
          ? {
              createSocket: (url) =>
                new WebSocket(url, {
                  headers: { Cookie: cookie, Origin: origin },
                }),
            }
          : {},
      ),
    );
    await controls.shutdown();
    const closeCode = await closed.promise;
    await expectError(() => client.call(reserve, input, { commandId: "late" }));
    return {
      receipt,
      events,
      sold,
      again,
      denied: denied.status,
      closeCode,
      errors,
    };
  } finally {
    await client.close();
  }
}

async function pressure(
  { clientPath, direct, viaRelay },
  controls = globalThis,
) {
  const { connect } = await import(clientPath);
  const parse = (input) => {
    if (typeof input !== "string") throw new Error("Invalid echo");
    return input;
  };
  const echo = { name: "echo", parseInput: parse, parseOutput: parse };
  const closed = Promise.withResolvers();
  const slow = await connect(new URL(viaRelay), {
    createSocket(url) {
      const ws = new WebSocket(url);
      ws.addEventListener("close", (event) => closed.resolve(event.code));
      return ws;
    },
  });
  const fast = await connect(new URL(direct));
  try {
    await slow.subscribe("pressure", parse, () => {});
    await controls.pauseReader();
    const closeCode = await closed.promise;
    const value = await fast.call(echo, "fast", { commandId: "cmd-fast" });
    return { closeCode, value };
  } finally {
    await Promise.all([fast.close(), slow.close()]);
  }
}

async function relayTo(port, run, observe) {
  let reader;
  let downstream;
  const relay = createServer((socket) => {
    downstream = socket;
    reader = createConnection(port, "127.0.0.1");
    observe?.(socket, reader);
    socket.pipe(reader).pipe(socket);
  });
  try {
    relay.listen(0, "127.0.0.1");
    await once(relay, "listening");
    return await bounded(
      "TCP relay",
      run("ws://127.0.0.1:" + relay.address().port + "/ws", () => reader),
    );
  } finally {
    downstream?.destroy();
    reader?.destroy();
    relay.close();
  }
}

// The other page is same-site but has a different origin. Observe the actual
// handshake to distinguish HTTP 403 with a valid cookie from a browser block.
async function foreignUpgrade(port, origin, attempt) {
  let request = "";
  let response = "";
  const rejected = await relayTo(port, attempt, (client, server) => {
    client.on("data", (chunk) => {
      request += chunk;
    });
    server.on("data", (chunk) => {
      response += chunk;
    });
  });
  assert.ok(request.toLowerCase().includes("origin: " + origin + "\r\n"));
  assert.ok(
    /^cookie: .*reservation=[^;\s]+/im.test(request),
    "Missing session cookie",
  );
  assert.ok(/^HTTP\/1\.1 403 /.test(response), "Expected HTTP 403");
  return rejected;
}

// Browsers offer no WebSocket.pause(). Stop reading the server side of
// the TCP relay only after the actual client's join succeeded.
async function slowReader(run, origin) {
  const server = await fixture(origin);
  try {
    const result = await relayTo(server.app.port, (viaRelay, reader) =>
      run(
        pressure,
        { direct: server.url.href, viaRelay },
        {
          async pauseReader() {
            reader().pause();
            await server.pressure(2, () => Bun.sleep(0));
            reader().resume();
          },
        },
      ),
    );
    assert.equal(result.value, "fast");
    assert.ok(
      [1013, 1006].includes(result.closeCode),
      "Expected slow reader disconnect",
    );
    assert.deepEqual(server.handled, ["fast"]);
  } finally {
    await server.app.stop();
    server.idle(0);
  }
}

async function qualify(browser) {
  const other = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () =>
      new Response("<!doctype html>", {
        headers: { "Content-Type": "text/html" },
      }),
  });
  let context;
  let demo;
  const errors = [];
  async function pageAt(origin) {
    if (!context) return;
    const page = await context.newPage();
    for (const file of ["client.js", "contract.js"]) {
      await page.route(origin + "/" + file, (route) =>
        route.fulfill({
          path: join(import.meta.dir, "browser", file),
          contentType: "text/javascript",
        }),
      );
    }
    await page.goto(origin);
    return page;
  }
  function driver(page) {
    return async (exercise, args, controls) => {
      if (!page)
        return exercise(
          {
            ...args,
            bun: true,
            clientPath: "stele-websocket/client",
            contractPath: "stele-websocket/examples/contract",
          },
          controls,
        );
      for (const [name, callback] of Object.entries(controls))
        await page.exposeFunction(name, callback);
      return page.evaluate(exercise, {
        ...args,
        clientPath: "/client.js",
        contractPath: "/contract.js",
      });
    };
  }
  try {
    const probe = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response(),
    });
    const port = probe.port;
    await probe.stop(true);
    demo = reservationDemo(port);
    await demo.app.listen(port);
    context = await browser?.newContext();
    context?.on("weberror", (error) => errors.push(error.error().message));
    const page = await pageAt(demo.origin);
    const foreign = await pageAt(other.url.origin);
    const result = await bounded(
      "Reservation",
      driver(page)(
        reservation,
        { origin: demo.origin },
        {
          thirdParty: (cookie) =>
            foreignUpgrade(port, other.url.origin, (url) =>
              foreign
                ? foreign.evaluate(refused, { url })
                : refused({ url, cookie, origin: other.url.origin }),
            ),
          revoke: () => demo.revoke("alice"),
          shutdown: () => demo.app.stop(),
        },
      ),
    );
    const sold = { sku: "A", confirmed: false, remaining: 0 };
    assert.deepEqual(result, {
      receipt: { ...sold, confirmed: true },
      events: [{ sku: "A", remaining: 0 }],
      sold,
      again: sold,
      denied: 403,
      closeCode: 1001,
      errors: ["denied", "disconnected", "disconnected"],
    });
    assert.match(
      demo.app.metrics,
      /stele_transport_active_sessions\{transport="stock"\} 0\n/,
    );
    assert.equal(demo.app.hasPendingWork(), false);
    await slowReader(driver(foreign), foreign && other.url.origin);
    assert.deepEqual(errors, []);
    console.log(
      (browser ? "Chromium" : "Bun") +
        " passed reservation, revocation, origin rejection, pressure and shutdown",
    );
  } finally {
    await Promise.all([context?.close(), other.stop(true), demo?.app.stop()]);
  }
}

await qualify();
const browser = await chromium.launch({ headless: true });
try {
  await qualify(browser);
} finally {
  await browser.close();
}
