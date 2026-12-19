import {
  DatabaseService,
  type DatabaseValue,
} from "../../packages/stele-database/src";

// Count read statements issued through the service. Setup and transactions are excluded.
export class MeasuredDatabase extends DatabaseService {
  private calls = 0;
  readonly timings: Array<{
    name: string;
    calls: number;
    p50_us: number;
    p95_us: number;
  }> = [];

  override query<T extends object = Record<string, unknown>>(
    sql: string,
    values?: readonly DatabaseValue[],
  ) {
    this.calls++;
    return super.query<T>(sql, values);
  }

  async measure(name: string, work: () => Promise<unknown>) {
    for (let i = 0; i < 20; i++) await work();
    const elapsed: number[] = [];
    this.calls = 0;
    for (let i = 0; i < 100; i++) {
      const start = performance.now();
      await work();
      elapsed.push((performance.now() - start) * 1000);
    }
    elapsed.sort((a, b) => a - b);
    this.timings.push({
      name,
      calls: this.calls / 100,
      p50_us: +elapsed[49]!.toFixed(2),
      p95_us: +elapsed[94]!.toFixed(2),
    });
  }
}
