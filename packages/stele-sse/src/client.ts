export type Subscription<T> = {
  url(cursor?: string): URL;
  events: readonly string[];
  parse(event: string, data: string): T;
  onEvent(value: T, id: string): void;
  signal?: AbortSignal;
  metrics?: SubscriptionMetrics;
} & (
  | { mode: "live"; cursor?: never; reload?: never }
  | {
      mode: "resume";
      cursor?: string;
      reload(signal: AbortSignal): Promise<string>;
    }
);

export class SubscriptionMetrics {
  private active = 0;
  private resumptions = 0;
  private resets = 0;

  snapshot() {
    return {
      active: this.active,
      resumptions: this.resumptions,
      resets: this.resets,
    };
  }

  open(resumed: boolean) {
    if (this.active < Number.MAX_SAFE_INTEGER) this.active++;
    if (resumed && this.resumptions < Number.MAX_SAFE_INTEGER)
      this.resumptions++;
  }

  close() {
    if (this.active > 0) this.active--;
  }

  reset() {
    if (this.resets < Number.MAX_SAFE_INTEGER) this.resets++;
  }
}

// A resume cursor must round-trip through both a URL and an HTTP header.
// Use printable ASCII, without surrounding whitespace or control characters.
function cursor(value: string) {
  if (typeof value !== "string" || !/^[\x21-\x7e]+$/.test(value))
    throw new TypeError("Invalid SSE resume cursor");
  return value;
}

export class Client<T> {
  private readonly lifetime = new AbortController();
  readonly signal = this.lifetime.signal;
  private readonly stop = () => this.lifetime.abort();
  private active = false;
  private connected = false;
  private stalled = false;
  confirmed: string | undefined;

  constructor(readonly options: Subscription<T>) {}

  start(run: () => Promise<void>) {
    return { close: this.stop, done: this.run(run) };
  }

  private async run(run: () => Promise<void>) {
    const { signal, mode, events } = this.options;
    if (signal?.aborted) return;
    signal?.addEventListener("abort", this.stop, { once: true });
    try {
      if (mode !== "live" && mode !== "resume")
        throw new TypeError("Expected live or resume mode");
      if (
        events.some(
          (name) =>
            !name ||
            /[\r\n]/.test(name) ||
            ["open", "error", "reset", "unavailable"].includes(name),
        )
      )
        throw new TypeError("Invalid or reserved SSE event name");
      if (mode === "resume" && this.options.cursor !== undefined)
        this.confirmed = cursor(this.options.cursor);
      await run();
    } finally {
      signal?.removeEventListener("abort", this.stop);
      this.disconnected();
    }
  }

  protected cancelled(error: unknown) {
    return (
      this.signal.aborted &&
      (error === this.signal.reason ||
        (error instanceof Error && error.name === "AbortError"))
    );
  }

  url() {
    const url = this.options.url(this.confirmed);
    if (this.signal.aborted) return;
    const secret =
      /^(?:(?:access|id|refresh)[_-]?)?token$|^authorization$|^api[_-]?key$/i;
    if (
      !/^https?:$/.test(url.protocol) ||
      url.username ||
      url.password ||
      [...url.searchParams.keys()].some((key) => secret.test(key))
    )
      throw new TypeError("Expected an HTTP(S) URL without credentials");
    return url;
  }

  opened() {
    if (this.active) return;
    this.options.metrics?.open(this.connected && this.confirmed !== undefined);
    this.connected = this.active = true;
  }

  disconnected() {
    if (this.active) this.options.metrics?.close();
    this.active = false;
  }

  deliver(event: string, data: string, id: string) {
    const value = this.options.parse(event, data);
    if (this.options.mode === "resume") cursor(id);
    if (this.signal.aborted) return;
    this.options.onEvent(value, id);
    if (this.options.mode === "resume" && id !== this.confirmed) {
      this.confirmed = id;
      this.stalled = false;
    }
  }

  async reset() {
    this.options.metrics?.reset();
    if (this.options.mode !== "resume")
      throw new Error("Cannot reset a live SSE subscription");
    if (this.stalled)
      throw new Error("Repeated SSE reset without cursor progress");
    let next: string;
    try {
      next = await this.options.reload(this.signal);
    } catch (error) {
      if (this.cancelled(error)) return;
      throw error;
    }
    if (this.signal.aborted) return;
    this.stalled = !this.confirmed || next === this.confirmed;
    this.confirmed = cursor(next);
  }
}
