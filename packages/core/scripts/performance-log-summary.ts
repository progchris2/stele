const levels = new Set([10, 20, 30, 40, 50, 60]);
const events = new Set(["server_started", "http_request", "http_rejected", "http_error", "application_event"]);
const expected = new Set(["30:server_started", "30:http_request", "40:http_rejected"]);

// Fixed-key counters, capped partial line and capped diagnostic records; no log queue.
export class BoundedLogSummary {
  private partial = "";
  private oversized = false;
  private rows = 0;
  private bytes = 0;
  private parsed = 0;
  private parseFailures = 0;
  private unexpected = 0;
  private records: Record<string, unknown>[] = [];
  private levelCounts: Record<string, number> = {};
  private eventCounts: Record<string, number> = {};
  constructor(readonly recordCap = 16, readonly lineCap = 8192) {}
  write(chunk: string) {
    this.bytes += Buffer.byteLength(chunk);
    let offset = 0;
    while (offset < chunk.length) {
      const newline = chunk.indexOf("\n", offset);
      const fragment = chunk.slice(offset, newline < 0 ? chunk.length : newline);
      if (!this.oversized) {
        if (this.partial.length + fragment.length > this.lineCap) { this.oversized = true; this.partial = ""; }
        else this.partial += fragment;
      }
      if (newline < 0) break;
      this.rows++;
      this.consume(); this.partial = ""; this.oversized = false;
      offset = newline + 1;
    }
  }
  private retain(record: Record<string, unknown>) {
    if (this.records.length < this.recordCap) this.records.push(record);
  }
  private consume() {
    try {
      if (this.oversized) throw new Error("oversized log line");
      const row = JSON.parse(this.partial);
      if (!row || typeof row !== "object" || Array.isArray(row)) throw new Error("log row is not an object");
      this.parsed++;
      const level = levels.has(row.level) ? String(row.level) : "unknown";
      const event = events.has(row.msg) ? row.msg as string : "unknown";
      this.levelCounts[level] = (this.levelCounts[level] ?? 0) + 1;
      this.eventCounts[event] = (this.eventCounts[event] ?? 0) + 1;
      if (!expected.has(`${level}:${event}`)) {
        this.unexpected++;
        this.retain({ kind: "unexpected-log", level, event, message: typeof row.msg === "string" ? row.msg.slice(0, 128) : null, status: typeof row.status === "number" ? row.status : null });
      }
    } catch (error) {
      this.parseFailures++;
      this.retain({ kind: "parse-failure", reason: this.oversized ? "oversized log line" : "invalid JSON log object" });
    }
  }
  snapshot() {
    return { rows: this.rows, bytes: this.bytes, parsedRows: this.parsed, parseFailures: this.parseFailures,
      levelCounts: { ...this.levelCounts }, eventCounts: { ...this.eventCounts }, unexpectedCount: this.unexpected,
      unexpectedRecords: this.records.map(record => ({ ...record })), diagnosticRecordCap: this.recordCap,
      diagnosticRecordsDropped: Math.max(0, this.unexpected + this.parseFailures - this.records.length),
      partialCharacters: this.partial.length, oversizedPartial: this.oversized, partialLineCapCharacters: this.lineCap,
      expectedLevelEvents: [...expected], scope: "Safe Pino parsed counting sink; not collector/disk logging throughput qualification" };
  }
}
