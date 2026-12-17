export type HealthProbe = () => unknown | Promise<unknown>;

/** Raw probes signal failure by rejection. Adapt a boolean predicate explicitly. */
export function booleanProbe(check: () => boolean | Promise<boolean>): HealthProbe {
  return async () => {
    if (await check() !== true) throw new Error("Health predicate failed");
  };
}

// A timeout bounds the caller, not the underlying driver operation. Keep that
// operation coalesced until it settles, including across timed-out requests.
export class BoundedProbe {
  private pending: Promise<boolean> | undefined;
  private outcome: Promise<boolean> | undefined;
  private cached: { value: boolean; expires: number } | undefined;

  constructor(
    private readonly probe: HealthProbe,
    private readonly budgetMs = 750,
    private readonly cacheMs = 250,
  ) {}

  get work(): Promise<boolean> | undefined { return this.pending; }

  async check(): Promise<boolean> {
    if (this.cached && this.cached.expires > Date.now())
      return this.cached.value;
    if (!this.pending) {
      const operation = Promise.resolve()
        .then(this.probe)
        .then(
          () => true,
          () => false,
        );
      this.pending = operation;
      // Share one bounded outcome for the entire raw-operation lifetime.
      // Retrying Promise.race after timeout would retain a new reaction on the
      // still-pending operation (and allocate a new timer) for every caller.
      this.outcome = new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), this.budgetMs);
        void operation.then((value) => {
          clearTimeout(timer);
          this.cached = { value, expires: Date.now() + this.cacheMs };
          this.pending = undefined;
          this.outcome = undefined;
          resolve(value);
        });
      });
    }
    return this.outcome!;
  }
}

export class Readiness {
  private readonly probes: BoundedProbe[];
  private pending: Promise<boolean> | undefined;
  private cached: { value: boolean; expires: number } | undefined;

  constructor(
    probes: readonly HealthProbe[],
    budgetMs = 750,
    private readonly cacheMs = 250,
    private readonly isReady: () => boolean = () => true,
  ) {
    this.probes = probes.map(
      (probe) => new BoundedProbe(probe, budgetMs, cacheMs),
    );
  }

  // A timed-out driver can still be using an injected service.
  get work(): Promise<boolean>[] {
    return this.probes.flatMap(probe => probe.work ? [probe.work] : []);
  }

  async check(): Promise<boolean> {
    // Lifecycle withdrawal must bypass dependency caches and win over probes
    // that were admitted before shutdown began.
    if (!this.isReady()) return false;
    const healthy = await this.checkDependencies();
    return this.isReady() && healthy;
  }

  private checkDependencies(): Promise<boolean> {
    if (this.cached && this.cached.expires > Date.now())
      return Promise.resolve(this.cached.value);
    return (this.pending ??= Promise.all(
      this.probes.map((probe) => probe.check()),
    )
      .then((results) => results.every(Boolean))
      .then((value) => {
        this.cached = { value, expires: Date.now() + this.cacheMs };
        this.pending = undefined;
        return value;
      }));
  }

  live = () =>
    Response.json(
      { status: "ok" },
      { headers: { "Cache-Control": "no-store" } },
    );
  ready = async () => {
    const ready = await this.check();
    return Response.json(
      { status: ready ? "ok" : "unavailable" },
      {
        status: ready ? 200 : 503,
        headers: { "Cache-Control": "no-store" },
      },
    );
  };
}
