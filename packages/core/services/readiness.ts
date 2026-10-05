export type HealthProbe = () => unknown | Promise<unknown>;

// A timeout bounds the caller, not the underlying driver operation. Keep that
// operation coalesced until it settles, including across timed-out requests.
export class BoundedProbe {
  private pending: Promise<boolean> | undefined;
  private cached: { value: boolean; expires: number } | undefined;

  constructor(
    private readonly probe: HealthProbe,
    private readonly budgetMs = 750,
    private readonly cacheMs = 250,
  ) {}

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
      void operation.then((value) => {
        this.cached = { value, expires: Date.now() + this.cacheMs };
        this.pending = undefined;
      });
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        this.pending,
        new Promise<false>((resolve) => {
          timer = setTimeout(() => resolve(false), this.budgetMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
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
  ) {
    this.probes = probes.map(
      (probe) => new BoundedProbe(probe, budgetMs, cacheMs),
    );
  }

  check(): Promise<boolean> {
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
