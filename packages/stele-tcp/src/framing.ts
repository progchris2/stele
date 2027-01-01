export interface TcpDecoder<T = Uint8Array> {
  /** True while part of the next frame is buffered, including its prefix. */
  readonly pending: boolean;
  /** Emit synchronously, in order. The caller can reuse chunk after push. */
  push(chunk: Uint8Array, emit: (body: T) => void): void;
  /** Reject an incomplete frame at EOF. */
  finish(): void;
}

export interface TcpFraming {
  encode(body: Uint8Array): Uint8Array;
  /** Return fresh, bounded state for each connection. */
  decoder(maxFrameBytes: number): TcpDecoder;
}

export function checkSize(bytes: number, limit = 0xffff_ffff): void {
  if (!Number.isInteger(bytes) || bytes < 1 || bytes > limit)
    throw new RangeError("Invalid TCP frame size");
}

export const lengthPrefixed: TcpFraming = {
  encode(body) {
    checkSize(body.byteLength);
    const frame = new Uint8Array(4 + body.byteLength);
    new DataView(frame.buffer).setUint32(0, body.byteLength);
    frame.set(body, 4);
    return frame;
  },

  decoder(maxFrameBytes) {
    checkSize(maxFrameBytes);
    let prefixBytes = 0;
    let length = 0;
    let body: Uint8Array | undefined;
    let filled = 0;

    return {
      get pending() {
        return prefixBytes > 0 || body !== undefined;
      },

      push(chunk, emit) {
        let offset = 0;
        while (offset < chunk.byteLength) {
          if (!body) {
            // Arithmetic keeps the high bit unsigned, even across chunks.
            length = length * 256 + chunk[offset++]!;
            if (++prefixBytes < 4) continue;
            checkSize(length, maxFrameBytes);
            body = new Uint8Array(length);
            prefixBytes = length = 0;
          }
          const count = Math.min(
            body.byteLength - filled,
            chunk.byteLength - offset,
          );
          body.set(chunk.subarray(offset, offset + count), filled);
          filled += count;
          offset += count;
          if (filled === body.byteLength) {
            const complete = body;
            body = undefined;
            filled = 0;
            emit(complete);
          }
        }
      },

      finish() {
        if (this.pending) throw new TypeError("Truncated TCP frame");
      },
    };
  },
};
