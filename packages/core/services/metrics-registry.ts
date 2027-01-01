import { Service } from "../application/components";
import type {
  OperationErrorCode,
  SessionMetrics,
} from "../application/transport-contract";

const methods = new Set([
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
  "TRACE",
  "CONNECT",
]);

function escapeLabel(label: string): string {
  return label
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("\n", "\\n");
}

const fallbackLabels = ["other", "unmatched", "rejected", "preflight"];
const maxPatterns = 1024;

type Outcome = "success" | OperationErrorCode;

const sessionFields = [
  ["active_sessions", "activeSessions", "gauge"],
  ["queued_messages", "queuedMessages", "gauge"],
  ["queued_bytes", "queuedBytes", "gauge"],
  ["rejected_total", "rejected", "counter"],
  ["slow_closures_total", "slowClosures", "counter"],
  ["errors_total", "errors", "counter"],
] as const;

export class TransportMetrics {
  active = 0;
  sessionMetrics?: SessionMetrics;
  get sessions(): SessionMetrics {
    return (this.sessionMetrics ??= {
      activeSessions: 0,
      queuedMessages: 0,
      queuedBytes: 0,
      rejected: 0,
      slowClosures: 0,
      errors: 0,
    });
  }
  readonly durations = new Map<Outcome, { count: number; seconds: number }>();

  observe(outcome: Outcome, started: number) {
    let value = this.durations.get(outcome);
    if (!value) {
      value = { count: 0, seconds: 0 };
      this.durations.set(outcome, value);
    }
    value.count++;
    value.seconds += (performance.now() - started) / 1000;
  }
}

export class Metrics extends Service {
  static inject = [] as const;
  readonly databasePools = new Set<
    () => { total: number; idle: number; waiting: number }
  >();
  private readonly patterns = new Map(
    fallbackLabels.map((label) => [label, label] as const),
  );
  active = 0;
  quotaRejected = 0;
  private readonly requests = new Map<
    string,
    { count: number; seconds: number; buckets: number[] }
  >();
  readonly bounds = [0.01, 0.05, 0.1, 0.5, 1, 3, 10];
  private readonly transports = new Map<string, TransportMetrics>();

  /** One label per declared transport, never per message or operation. */
  registerTransport(name: string): TransportMetrics {
    let metrics = this.transports.get(name);
    if (!metrics) {
      metrics = new TransportMetrics();
      this.transports.set(name, metrics);
    }
    return metrics;
  }

  /** Only register configuration patterns, never request paths. */
  registerRoute(pattern: string): void {
    if (
      this.patterns.size < maxPatterns + fallbackLabels.length &&
      pattern.length <= 256 &&
      !pattern.includes("\r")
    ) {
      this.patterns.set(pattern, escapeLabel(pattern));
    }
  }

  observe(route: string, status: number, seconds: number, method = "other") {
    const label = this.patterns.get(route) ?? "other";
    if (!methods.has(method)) method = "other";
    const category =
      status >= 500
        ? "5xx"
        : status >= 400
          ? "4xx"
          : status >= 300
            ? "3xx"
            : status >= 200
              ? "2xx"
              : "1xx";
    const key = `route="${label}",status="${category}",method="${method}"`;
    let value = this.requests.get(key);
    if (!value) {
      value = { count: 0, seconds: 0, buckets: this.bounds.map(() => 0) };
      this.requests.set(key, value);
    }
    value.count++;
    value.seconds += seconds;
    for (let i = 0; i < this.bounds.length; i++) {
      if (seconds <= this.bounds[i]!) value.buckets[i]!++;
    }
  }

  render(): string {
    const lines = [
      "# TYPE stele_http_duration_seconds histogram",
      "# TYPE stele_http_active gauge",
      `stele_http_active ${this.active}`,
      "# TYPE stele_quota_rejected_total counter",
      `stele_quota_rejected_total ${this.quotaRejected}`,
      "# TYPE stele_process_resident_bytes gauge",
      `stele_process_resident_bytes ${process.memoryUsage().rss}`,
      "# TYPE stele_process_cpu_seconds_total counter",
      `stele_process_cpu_seconds_total ${(process.cpuUsage().user + process.cpuUsage().system) / 1_000_000}`,
    ];
    if (this.transports.size) {
      lines.push("# TYPE stele_operation_active gauge");
      lines.push("# TYPE stele_operation_duration_seconds summary");
      let sessionTypes = false;
      for (const [name, metrics] of this.transports) {
        const label = `transport="${escapeLabel(name)}"`;
        lines.push(`stele_operation_active{${label}} ${metrics.active}`);
        if (metrics.sessionMetrics) {
          for (const [suffix, field, kind] of sessionFields) {
            const metric = `stele_transport_${suffix}`;
            if (!sessionTypes) lines.push(`# TYPE ${metric} ${kind}`);
            lines.push(`${metric}{${label}} ${metrics.sessionMetrics[field]}`);
          }
          sessionTypes = true;
        }
        for (const [outcome, value] of metrics.durations) {
          const labels = `${label},outcome="${outcome}"`;
          lines.push(
            `stele_operation_duration_seconds_count{${labels}} ${value.count}`,
            `stele_operation_duration_seconds_sum{${labels}} ${value.seconds}`,
          );
        }
      }
    }
    const pools = [...this.databasePools].map((snapshot) => snapshot());
    for (const field of ["total", "idle", "waiting"] as const) {
      lines.push(`# TYPE stele_database_pool_${field} gauge`);
      lines.push(
        `stele_database_pool_${field} ${pools.reduce((sum, pool) => sum + pool[field], 0)}`,
      );
    }
    for (const [labels, value] of this.requests) {
      this.bounds.forEach((bound, i) =>
        lines.push(
          `stele_http_duration_seconds_bucket{${labels},le="${bound}"} ${value.buckets[i]}`,
        ),
      );
      lines.push(
        `stele_http_duration_seconds_bucket{${labels},le="+Inf"} ${value.count}`,
      );
      lines.push(`stele_http_duration_seconds_count{${labels}} ${value.count}`);
      lines.push(`stele_http_duration_seconds_sum{${labels}} ${value.seconds}`);
    }
    return lines.join("\n") + "\n";
  }
}
