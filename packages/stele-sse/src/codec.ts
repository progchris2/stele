export type EventFrame<T> = {
  event: string;
  data: T;
  id?: string;
  retry?: number;
};

export type WireEvent = {
  event: string;
  data: string;
  lastEventId: string;
};

const encoder = new TextEncoder();

export function encode<T>(
  { event, data, id, retry }: EventFrame<T>,
  serialize: (value: T) => string,
): Uint8Array {
  if (typeof event !== "string" || /[\r\n]/.test(event))
    throw new TypeError("Invalid SSE event name");
  if (
    id !== undefined &&
    (typeof id !== "string" || /[\r\n]/.test(id) || id.includes("\0"))
  )
    throw new TypeError("Invalid SSE id");
  if (retry !== undefined && (!Number.isSafeInteger(retry) || retry < 0))
    throw new RangeError("Invalid SSE retry delay");

  const lines = [];
  if (id !== undefined) lines.push("id: " + id);
  lines.push("event: " + event);
  if (retry !== undefined) lines.push("retry: " + retry);
  for (const line of serialize(data).split(/\r\n|[\r\n]/))
    lines.push("data: " + line);
  return encoder.encode(lines.join("\n") + "\n\n");
}

class EventParser {
  private readonly utf8 = new TextDecoder("utf-8", { ignoreBOM: true });
  private firstLine = true;
  private event = "";
  private data: string[] = [];
  private lastEventId = "";

  private bytes: Uint8Array;
  private length = 0;
  private size = 0;
  private afterCR = false;

  constructor(
    private readonly maxBytes: number,
    private readonly onRetry?: (ms: number) => void,
  ) {
    this.bytes = new Uint8Array(Math.min(256, maxBytes));
  }

  push(byte: number): WireEvent | undefined {
    // Dispatch on CR immediately. A following LF never starts a new block.
    const pairedLF = this.afterCR && byte === 10;
    this.afterCR = byte === 13;
    if (pairedLF && !this.size) return;
    if (++this.size > this.maxBytes)
      throw new RangeError("SSE block too large");
    if (pairedLF) return;
    if (this.afterCR || byte === 10) return this.endLine();

    if (this.length === this.bytes.length) {
      const expanded = new Uint8Array(Math.min(2 * this.length, this.maxBytes));
      expanded.set(this.bytes);
      this.bytes = expanded;
    }
    this.bytes[this.length++] = byte;
  }

  private endLine(): WireEvent | undefined {
    let line = this.utf8.decode(this.bytes.subarray(0, this.length));
    this.length = 0;
    if (this.firstLine && line.startsWith("\uFEFF")) line = line.slice(1);
    this.firstLine = false;

    if (!line) {
      this.size = 0;
      const event = this.event || "message";
      this.event = "";
      if (!this.data.length) return;
      const data = this.data.join("\n");
      this.data = [];
      return { event, data, lastEventId: this.lastEventId };
    }

    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    const value = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
    switch (field) {
      case "data":
        this.data.push(value);
        break;
      case "event":
        this.event = value;
        break;
      case "id":
        if (!value.includes("\0")) this.lastEventId = value;
        break;
      case "retry":
        if (/^[0-9]+$/.test(value) && Number.isSafeInteger(Number(value)))
          this.onRetry?.(Number(value));
        break;
    }
  }
}

class EventReader implements AsyncIterableIterator<WireEvent> {
  private reader:
    Pick<ReadableStreamDefaultReader<Uint8Array>, "cancel"> | undefined;
  private readonly events = this.read();

  constructor(
    private readonly body: ReadableStream<Uint8Array>,
    private readonly maxBytes: number,
    private readonly onRetry?: (ms: number) => void,
  ) {}

  [Symbol.asyncIterator]() {
    return this;
  }

  next() {
    return this.events.next();
  }

  async return() {
    // An async generator's return alone would queue behind a pending read.
    const cancelled = this.reader?.cancel();
    const closed = this.events.return();
    await cancelled;
    return closed;
  }

  private async *read(): AsyncGenerator<WireEvent, void> {
    const parser = new EventParser(this.maxBytes, this.onRetry);
    const reader = this.body.getReader();
    this.reader = reader;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) return;
        for (const byte of value) {
          const event = parser.push(byte);
          if (event) yield event;
        }
      }
    } catch (error) {
      // A stalled source must not delay the decoding error or lock release.
      void reader.cancel(error).catch(() => {});
      throw error;
    } finally {
      reader.releaseLock();
      this.reader = undefined;
    }
  }
}

export function decode(
  body: ReadableStream<Uint8Array>,
  maxBytes: number,
  onRetry?: (ms: number) => void,
): AsyncIterable<WireEvent> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1)
    throw new RangeError("Invalid SSE block size");
  return new EventReader(body, maxBytes, onRetry);
}
