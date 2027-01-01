import { Client, type Subscription } from "./client";

export { SubscriptionMetrics, type Subscription } from "./client";

function generation<T>(client: Client<T>) {
  return new Promise<void>((resolve, reject) => {
    const url = client.url();
    if (!url) return resolve();
    const source = new EventSource(url);
    let closed = false;
    const dispose = () => {
      if (closed) return;
      closed = true;
      client.signal.removeEventListener("abort", close);
      source.close();
      client.disconnected();
    };
    const close = () => {
      dispose();
      // close() may run in a callback's finally block. Stop dispatch now,
      // but let its exception reach fail() before settling this generation.
      queueMicrotask(resolve);
    };
    const fail = (error: unknown) => {
      dispose();
      reject(error);
    };
    client.signal.addEventListener("abort", close, { once: true });
    if (client.signal.aborted) return close();
    source.addEventListener("open", () => {
      if (!closed) client.opened();
    });
    source.addEventListener("error", () => {
      if (closed) return;
      client.disconnected();
      // CONNECTING belongs to the browser. It preserves Last-Event-ID on
      // ordinary disconnects, including EOF after an unavailable event.
      if (source.readyState === EventSource.CLOSED)
        fail(new Error("EventSource connection failed"));
    });
    source.addEventListener("reset", close);
    for (const name of new Set(client.options.events)) {
      source.addEventListener(name, (event) => {
        if (closed) return;
        try {
          const message = event as MessageEvent<string>;
          client.deliver(name, message.data, message.lastEventId);
        } catch (error) {
          fail(error);
        }
      });
    }
  });
}

export function subscribe<T>(options: Subscription<T>) {
  const client = new Client(options);
  return client.start(async () => {
    while (!client.signal.aborted) {
      await generation(client);
      if (!client.signal.aborted) await client.reset();
    }
  });
}
