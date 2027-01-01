import type { EventFrame } from "stele-sse";
import type { History, Mode, Sample } from "./history";

export function cursorFor(station: string, id: string) {
  return Buffer.from("2:" + station + ":" + id).toString("base64url");
}

export function position(station: string, cursor: string, mode: Mode) {
  if (Buffer.byteLength(cursor) > 256) return;
  const id =
    mode === "legacy"
      ? cursor
      : Buffer.from(cursor, "base64url").toString().split(":")[2];
  if (!id || !/^(?:0|[1-9]\d{0,15})-(?:0|[1-9]\d{0,9})$/.test(id)) return;
  // Canonical round trip also checks the version, station and exact field count.
  if (mode === "resume" && cursorFor(station, id) !== cursor) return;
  return id;
}

export async function* readings(
  history: History,
  station: string,
  cursor: string,
  mode: Mode,
  signal: AbortSignal,
): AsyncIterable<EventFrame<Sample | Record<string, never>>> {
  try {
    if (signal.aborted) return;
    const live = cursor === "";
    if (live) cursor = (await history.latest(station, 1))[0]?.id ?? "0-0";
    while (!signal.aborted) {
      // Only an explicit legacy 0-0 opts into replaying whatever remains.
      const readMode = live && cursor === "0-0" ? "resume" : mode;
      const result = await history.after(station, cursor, readMode);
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
    if (!signal.aborted) yield { event: "unavailable", data: {} };
  }
}
