import type { EventFrame } from "stele-sse";
import type { History, Mode, Sample } from "./history";

const maxIdPart = (1n << 64n) - 1n;

export function cursorFor(station: string, id: string) {
  return Buffer.from("2:" + station + ":" + id).toString("base64url");
}

export function position(station: string, cursor: string, mode: Mode) {
  if (Buffer.byteLength(cursor) > 256) return;
  const id =
    mode === "legacy"
      ? cursor
      : Buffer.from(cursor, "base64url").toString().split(":")[2];
  if (!id) return;
  const parts = /^(0|[1-9]\d{0,19})-(0|[1-9]\d{0,19})$/.exec(id);
  if (!parts || BigInt(parts[1]!) > maxIdPart || BigInt(parts[2]!) > maxIdPart)
    return;
  // Canonical round trip also checks the version, station and exact field count.
  if (mode === "resume" && cursorFor(station, id) !== cursor) return;
  return id;
}

export async function* unavailable() {
  yield { event: "unavailable", data: {} };
}

export async function* readings(
  history: History,
  station: string,
  cursor: string,
  mode: Mode,
  signal: AbortSignal,
): AsyncIterable<EventFrame<Sample | Record<string, never>>> {
  try {
    while (!signal.aborted) {
      // An empty live start needs the gap check. Only an explicit legacy
      // 0-0 opts into replaying whatever remains.
      const readMode = cursor === "" ? "resume" : mode;
      const result = await history.after(station, cursor || "0-0", readMode);
      if (signal.aborted) return;
      if (result.kind === "reset") {
        yield { event: "reset", data: {} };
        return;
      }
      if (!result.samples.length) await history.waitForPoll(station);
      for (const sample of result.samples) {
        if (signal.aborted) return;
        cursor = sample.id;
        yield {
          event: "reading",
          id: mode === "legacy" ? cursor : cursorFor(station, cursor),
          data: sample,
        };
      }
    }
  } catch {
    if (!signal.aborted) yield* unavailable();
  }
}
