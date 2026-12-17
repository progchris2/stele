// Example-owned lifecycle, deliberately independent of framework composition/DI.
export function deadline(budgetMs: number, clock = () => performance.now()) {
  const expires = clock() + budgetMs;
  return {
    remaining(cap = Infinity) {
      const left = Math.min(cap, expires - clock());
      if (left <= 0) throw new Error('Deadline exhausted');
      return left;
    },
    async guard<T>(operation: () => Promise<T>, cap = Infinity): Promise<T> {
      const left = this.remaining(cap);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          Promise.resolve().then(operation),
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Deadline exhausted')), left); }),
        ]);
      } finally { clearTimeout(timer); }
    },
  };
}

export function lifecycle(options: {
  stopBusiness(): Promise<void>;
  hasPendingWork?: () => boolean;
  stopResources?(): Promise<void>;
  stopManagement(): Promise<void>;
  budgetMs?: number;
}) {
  let ready = false;
  let stopping: Promise<void> | undefined;
  return {
    isReady: () => ready,
    started() { if (!stopping) ready = true; },
    stop() {
      // Synchronous withdrawal wins over cached/in-flight dependency probes.
      ready = false;
      return stopping ??= (async () => {
        const budget = deadline(options.budgetMs ?? 8000);
        const errors: unknown[] = [];
        try {
          try { await budget.guard(options.stopBusiness); }
          catch (error) { errors.push(error); }
          // Failed or unknown drain cannot authorize dependency cleanup.
          if (options.hasPendingWork?.() === false) {
            try { if (options.stopResources) await budget.guard(options.stopResources); }
            catch (error) { errors.push(error); }
          } else { errors.push(new Error('Dependencies retained: business work pending or unknown')); }
        } finally {
          // Management is last, including failure paths. Calling stop itself is
          // synchronous even when its completion cannot fit the remaining budget.
          const close = options.stopManagement();
          void close.catch(() => {});
          try { await budget.guard(() => close); }
          catch
 (error) { errors.push(error); }
        }
        if (errors.length) throw new AggregateError(errors, 'Example shutdown failed');
      })();
    },
  };
}
