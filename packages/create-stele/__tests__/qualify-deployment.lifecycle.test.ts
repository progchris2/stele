import { describe, it, expect } from 'vitest';
import { HealthModule } from '../../core/modules/health-module';
import { deadline, lifecycle } from '../examples/ops-01/lifecycle';

function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}
const ctx = { method: 'GET', pathname: '/health/ready', params: {}, query: new URLSearchParams() };

describe('OPS01 example management lifecycle', () => {
  it('withdraws synchronously while business drain is held; management stays up and resources close before management', async () => {
    const pending = gate();
    let busy = true, alive = true;
    const events: string[] = [];
    let management: ReturnType<typeof Bun.serve>;
    const owner = lifecycle({
      stopBusiness: async () => { events.push('business-stop'); await pending.promise; busy = false; events.push('business-settled'); },
      hasPendingWork: () => busy,
      stopResources: async () => { alive = false; events.push('resources'); },
      stopManagement: async () => { events.push('management'); await management.stop(true); },
    });
    const health = new HealthModule({ isReady: owner.isReady, readinessProbes: [() => { if (!alive) throw Error('closed'); }], probeCacheMs: 0 });
    const handlers = await health.getRouteHandlers();
    management = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: req => handlers['health.ready']!(req, ctx) });
    const url = `http://127.0.0.1:${management.port}/health/ready`;
    try {
      expect((await fetch(url)).status).toBe(503);
      owner.started(); expect((await fetch(url)).status).toBe(200);
      const stopped = owner.stop();
      expect(owner.isReady()).toBe(false);
      expect(owner.stop()).toBe(stopped);
      expect((await fetch(url)).status).toBe(503);
      expect(alive).toBe(true); expect(events).toEqual(['business-stop']);
      pending.release(); await stopped;
      expect(events).toEqual(['business-stop', 'business-settled', 'resources', 'management']);
      expect(alive).toBe(false);
    } finally { pending.release(); await management.stop(true); }
  });

  it.each([true, undefined])('retains dependencies for failed pending/unknown drain (%s) but always closes management last', async busy => {
    const events: string[] = [];
    const owner = lifecycle({
      stopBusiness: async () => { events.push('business'); throw Error('drain failed'); },
      ...(busy === undefined ? {} : { hasPendingWork: () => busy }),
      stopResources: async () => { events.push('resources'); },
      stopManagement: async () => { events.push('management'); },
    });
    owner.started();
    await expect(owner.stop()).rejects.toThrow('Example shutdown failed');
    expect(owner.isReady()).toBe(false);
    expect(events).toEqual(['business', 'management']);
  });

  it('does not hide a quiescent drain error and closes management after a resource-cleanup exception', async () => {
    const events: string[] = [];
    const owner = lifecycle({
      stopBusiness: async () => { events.push('business'); throw Error('stop error'); },
      hasPendingWork: () => false,
      stopResources: async () => { events.push('resources'); throw Error('resource error'); },
      stopManagement: async () => { events.push('management'); },
    });
    await expect(owner.stop()).rejects.toMatchObject({ errors: [expect.objectContaining({ message: 'stop error' }), expect.objectContaining({ message: 'resource error' })] });
    expect(events).toEqual(['business', 'resources', 'management']);
  });

  it('bounds a hung business stop, retains pending dependencies, and invokes final management close', async () => {
    const events: string[] = [];
    const owner = lifecycle({
      budgetMs: 20, stopBusiness: () => new Promise(() => {}), hasPendingWork: () => true,
      stopResources: async () => { events.push('resources'); },
      stopManagement: async () => { events.push('management'); },
    });
    await expect(owner.stop()).rejects.toThrow();
    expect(events).toEqual(['management']);
  });
});

describe('OPS01 monotonic deadline', () => {
  it('shares a hard clock deadline across phases instead of resetting per command', async () => {
    let clock = 100;
    const budget = deadline(25, () => clock);
    expect(budget.remaining(10)).toBe(10);
    clock = 120; expect(budget.remaining(10)).toBe(5);
    clock = 125;
    expect(() => budget.remaining()).toThrow('Deadline exhausted');
    let launched = false;
    await expect(budget.guard(async () => { launched = true; })).rejects.toThrow();
    expect(launched).toBe(false);
  });
  it('bounds hung output/phase promises independently of natural completion', async () => {
    const start = performance.now();
    await expect(deadline(20).guard(() => new Promise(() => {}))).rejects.toThrow('Deadline exhausted');
    expect(performance.now() - start).toBeLessThan(500);
  });
});
