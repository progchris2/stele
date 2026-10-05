const routes = new Map([
  ["/login", "login"], ["/register", "register"],
  ["/oauth2/login", "oidc_login"], ["/oauth2/authorize", "authorize"],
  ["/oauth2/consent", "consent"], ["/oauth2/token", "token"],
  ["/oauth2/revoke", "revoke"], ["/oauth2/logout", "logout"],
  ["/oauth2/consent/withdraw", "withdraw"],
  ["/health/live", "live"], ["/health/ready", "ready"],
  ["/.well-known/openid-configuration", "discovery"],
  ["/.well-known/jwks.json", "jwks"],
]);
export function routeLabel(url: string): string {
  return routes.get(new URL(url).pathname) ?? "other";
}

class Metrics {
  readonly databasePools = new Set<() => { total: number; idle: number; waiting: number }>();
    active = 0;
  hashing = 0;
  hashRejected = 0;
  quotaRejected = 0;
  private readonly requests = new Map<string, { count: number; seconds: number; buckets: number[] }>();
  readonly bounds = [0.01, 0.05, 0.1, 0.5, 1, 3, 10];

  observe(route: string, status: number, seconds: number) {
    // Callers cannot inject unbounded labels.
    if (![...routes.values(), "other"].includes(route)) route = "other";
    const category = status >= 500 ? "5xx" : status >= 400 ? "4xx" : status >= 300 ? "3xx" : "2xx";
    const key = `route="${route}",status="${category}"`;
    const value = this.requests.get(key) ?? { count: 0, seconds: 0, buckets: this.bounds.map(() => 0) };
    value.count++;
    value.seconds += seconds;
    this.bounds.forEach((bound, i) => { if (seconds <= bound) value.buckets[i]!++; });
    this.requests.set(key, value);
  }

  render(): string {
    const lines = [
      "# TYPE oidc_http_duration_seconds histogram",
      "# TYPE oidc_http_active gauge",
      `oidc_http_active ${this.active}`,
      "# TYPE oidc_hash_active gauge", `oidc_hash_active ${this.hashing}`,
      "# TYPE oidc_hash_rejected_total counter", `oidc_hash_rejected_total ${this.hashRejected}`,
      "# TYPE oidc_quota_rejected_total counter", `oidc_quota_rejected_total ${this.quotaRejected}`,
      "# TYPE oidc_process_resident_bytes gauge", `oidc_process_resident_bytes ${process.memoryUsage().rss}`,
      "# TYPE oidc_process_cpu_seconds_total counter",
      `oidc_process_cpu_seconds_total ${(process.cpuUsage().user + process.cpuUsage().system) / 1_000_000}`,
    ];
    const pools = [...this.databasePools].map((snapshot) => snapshot());
    for (const field of ["total", "idle", "waiting"] as const) {
      lines.push(`# TYPE oidc_database_pool_${field} gauge`);
      lines.push(`oidc_database_pool_${field} ${pools.reduce((sum, pool) => sum + pool[field], 0)}`);
    }
    for (const [labels, value] of this.requests) {
      this.bounds.forEach((bound, i) => lines.push(`oidc_http_duration_seconds_bucket{${labels},le="${bound}"} ${value.buckets[i]}`));
      lines.push(`oidc_http_duration_seconds_bucket{${labels},le="+Inf"} ${value.count}`);
      lines.push(`oidc_http_duration_seconds_count{${labels}} ${value.count}`);
      lines.push(`oidc_http_duration_seconds_sum{${labels}} ${value.seconds}`);
    }
    return lines.join("\n") + "\n";
  }
}
export const metrics = new Metrics();
