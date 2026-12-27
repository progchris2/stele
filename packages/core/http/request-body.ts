import { isUtf8 } from "node:buffer";

const JSON_MEDIA_TYPE = /^application\/(?:[a-z0-9!#$&^_.+-]+\+)?json$/i;
// Avoid the extra UTF-8 scan and buffer transfer on small bodies.
export const largeBodyBytes = 4 * 1024;
const verifiedUtf8Json = new WeakSet<Request>();

export function hasJsonMediaType(request: Request): boolean {
  const type = request.headers.get("content-type")?.split(";", 1)[0]?.trim();
  return !!type && JSON_MEDIA_TYPE.test(type);
}

// Only the network transport records sizes, after reading the actual bytes.
// A new Request (including a middleware replacement) must earn its own limit check.
const measured = new WeakMap<Request, number>();

// Bun can keep a small fixed frame in its native immutable Blob. A Blob
// may carry an inferred type even when the sender supplied no Content-Type.
export function bufferedBlob(request: Request, blob: Blob, signal: AbortSignal): Request {
  const input = new Request(request.url, {
    method: request.method,
    headers: request.headers,
    signal,
    body: blob,
  });
  if (blob.type && !request.headers.has("content-type")) input.headers.delete("content-type");
  measured.set(input, blob.size);
  return input;
}

export function bufferedRequest(
  request: Request,
  bytes: Uint8Array,
  signal: AbortSignal,
  ownership: "owned" | "borrowed" = "borrowed",
): Request {
  // DOM BodyInit excludes shared buffers. Preserve the bounds of subarray views.
  const body =
    bytes.buffer instanceof ArrayBuffer
      ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      : new Uint8Array(bytes);
  const size = body.byteLength;
  const full = size === body.buffer.byteLength;
  // Scan private bytes while they are hot. Never trust a shared or borrowed
  // view across construction of the network request.
  const large = size >= largeBodyBytes;
  const owned = ownership === "owned" && full;
  const verified = large && owned && hasJsonMediaType(request) && isUtf8(body);
  const input = new Request(request.url, {
    method: request.method,
    headers: request.headers,
    signal,
    body: full ? body.buffer : body,
  });
  measured.set(input, size);
  if (large) {
    // Request.json() alone can silently replace malformed UTF-8.
    if (verified || (!owned && hasJsonMediaType(input) && isUtf8(body))) {
      verifiedUtf8Json.add(input);
    }
    // Request snapshots BufferSource bytes synchronously. Release the transport's
    // private allocation now, never a stream chunk or a view of a larger buffer.
    if (owned) body.buffer.transfer(0);
  }
  return input;
}

export function bufferedSize(request: Request): number | undefined {
  return measured.get(request);
}

export function canReadNativeJson(request: Request, limit: number): boolean {
  return (
    verifiedUtf8Json.has(request) &&
    measured.get(request)! <= limit &&
    !request.bodyUsed &&
    // Middleware can change the media type after admission.
    hasJsonMediaType(request)
  );
}
