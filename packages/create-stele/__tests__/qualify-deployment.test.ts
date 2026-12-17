import { describe, it, expect, vi } from 'vitest';
import { owned, selector, expected, canonicalJson, semanticContainer, invariantInspectTemplate, windowAccounting, assertOfferAccounting } from '../scripts/qualify-deployment.helpers';
const id = 'a'.repeat(64), image = `sha256:${'c'.repeat(64)}`, otherImage = `sha256:${'d'.repeat(64)}`;
const a = { id, release: 'A', endpoint: 'http://127.0.0.1:1234' }, b = { id: 'b'.repeat(64), release: 'B', endpoint: 'http://127.0.0.1:5678' };

describe('OPS01 owned identity and admission', () => {
  it('requires full container ID, exact name, structured owner label and intended immutable image ID', () => {
    const info = { Id: id, Image: image, Name: '/owned', Config: { Labels: { 'stele.ops01.owner': 'run' } } };
    expect(owned(info, id, 'owned', 'run', image)).toBe(true);
    expect(owned(info, id.slice(0, 12), 'owned', 'run', image)).toBe(false);
    expect(owned(info, id, 'other', 'run', image)).toBe(false);
    expect(owned(info, id, 'owned', 'other', image)).toBe(false);
    expect(owned(info, id, 'owned', 'run', otherImage)).toBe(false);
    expect(owned(info, id, 'owned', 'run', 'tag:a')).toBe(false);
  });
  it.each(['ambiguous-create recovery', 'start', 'stop', 'removal'])('wrong-image container cannot authorize %s, even with the exact name/ID/label', operation => {
    const action = vi.fn();
    const wrong = { Id: id, Image: otherImage, Name: '/owned', Config: { Labels: { 'stele.ops01.owner': 'run' } } };
    const guard = () => { if (!owned(wrong, id, 'owned', 'run', image)) throw Error(`Refused ${operation}`); action(); };
    expect(guard).toThrow(); expect(action).not.toHaveBeenCalled();
  });
  it('preserves selected target on refusal and snapshots admitted requests', () => {
    const s = selector(a), admitted = s.snapshot();
    expect(() => s.promote(b, false)).toThrow(); expect(s.snapshot()).toEqual(a);
    s.promote(b, true); expect(admitted).toEqual(a); expect(s.snapshot()).toEqual(b);
    expect(expected(200, { release: 'A' }, admitted)).toBe(true);
    expect(expected(200, { release: 'A' }, s.snapshot())).toBe(false);
  });
  it('rejects every unexpected offered status, absent body and wrong identity', () => {
    for (const status of [0, 201, 404, 500, 502, 503]) expect(expected(status, { release: 'A' }, a)).toBe(false);
    expect(expected(200, { release: 'B' }, a)).toBe(false); expect(expected(200, null, a)).toBe(false);
  });
});

function inspection() {
  return {
    Id: id, Image: image, Name: '/protected', Path: '/bin/app', Args: ['--first', '--second'],
    Config: { Image: 'mutable:tag', Env: ['TOKEN=unrelated-secret', 'A=1'], Labels: { 'comma-label': 'one,two', other: 'three' }, Cmd: ['a', 'b'], Entrypoint: ['/bin/app'], User: '1000', WorkingDir: '/app' },
    HostConfig: { ReadonlyRootfs: true, Memory: 1024, Binds: ['/full/source:/full/dest:ro'], Mounts: [{ Type: 'bind', Source: '/full/source', Target: '/full/dest', BindOptions: { Propagation: 'rprivate' } }], PortBindings: { '8080/tcp': [{ HostIp: '127.0.0.1', HostPort: '1234' }, { HostIp: '::1', HostPort: '5678' }] } },
    Mounts: [
      { Type: 'bind', Source: '/full/source', Destination: '/full/dest', Mode: 'ro', RW: false, Propagation: 'rprivate' },
      { Type: 'volume', Name: 'full-volume-name', Driver: 'local', Source: '/var/lib/docker/volumes/full-volume-name/_data', Destination: '/data', Mode: 'rw', RW: true, Propagation: '' },
    ],
    NetworkSettings: { Ports: { '8080/tcp': [{ HostIp: '127.0.0.1', HostPort: '1234' }, { HostIp: '::1', HostPort: '5678' }] }, Networks: { bridge: { NetworkID: 'network', EndpointID: 'endpoint', IPAddress: '172.17.0.2', Aliases: ['a', 'b'], DNSNames: ['one', 'two'] } } },
    State: { Status: 'running', Running: true, Paused: false, Restarting: false, OOMKilled: false, Dead: false, ExitCode: 0, StartedAt: '2026-10-06T00:00:00Z', FinishedAt: '0001-01-01T00:00:00Z', HealthStatus: 'healthy' }, RestartCount: 0,
  };
}
const key = new Uint8Array(32).fill(7);
const digest = (info: ReturnType<typeof inspection>) => semanticContainer(info, key).invariantHmacSha256;
describe('OPS01 authoritative semantic Docker inventory', () => {
  it('sorts object keys and only known unordered complete records, retaining duplicate records', () => {
    const first = inspection(), reordered = structuredClone(first);
    reordered.Config.Labels = { other: 'three', 'comma-label': 'one,two' };
    reordered.Mounts.reverse(); reordered.HostConfig.PortBindings['8080/tcp'].reverse(); reordered.NetworkSettings.Ports['8080/tcp'].reverse();
    reordered.NetworkSettings.Networks.bridge.Aliases.reverse(); reordered.NetworkSettings.Networks.bridge.DNSNames.reverse();
    expect(digest(first)).toBe(digest(reordered));
    reordered.Mounts.push(reordered.Mounts[0]!); expect(digest(first)).not.toBe(digest(reordered));
    expect(canonicalJson({ b: 2, a: 1 })).toBe(canonicalJson({ a: 1, b: 2 }));
  });
  it.each(['actual image ID', 'mount source', 'mount destination', 'mount mode', 'mount options', 'structured label comma value', 'host port config', 'network binding', 'unrelated config', 'environment value', 'configured image tag', 'host resource setting', 'running state', 'started time', 'restart count'])('rejects changed %s', change => {
    const first = inspection(), changed = structuredClone(first);
    switch (change) {
      case 'actual image ID': changed.Image = otherImage; break;
      case 'mount source': changed.Mounts[0]!.Source = '/different/full/source'; break;
      case 'mount destination': changed.Mounts[0]!.Destination = '/different/dest'; break;
      case 'mount mode': changed.Mounts[0]!.Mode = 'rw'; changed.Mounts[0]!.RW = true; break;
      case 'mount options': changed.HostConfig.Mounts[0]!.BindOptions.Propagation = 'rshared'; break;
      case 'structured label comma value': changed.Config.Labels = { 'comma-label': 'one', other: 'two,three' }; break;
      case 'host port config': changed.HostConfig.PortBindings['8080/tcp'][0]!.HostPort = '9999'; break;
      case 'network binding': changed.NetworkSettings.Ports['8080/tcp'][0]!.HostIp = '0.0.0.0'; break;
      case 'unrelated config': changed.Config.WorkingDir = '/elsewhere'; break;
      case 'environment value': changed.Config.Env[0] = 'TOKEN=changed-secret'; break;
      case 'configured image tag': changed.Config.Image = 'different:tag'; break;
      case 'host resource setting': changed.HostConfig.Memory = 2048; break;
      case 'running state': changed.State.Running = false; break;
      case 'started time': changed.State.StartedAt = '2026-10-08T00:00:00Z'; break;
      case 'restart count': changed.RestartCount = 1; break;
    }
    expect(digest(changed)).not.toBe(digest(first));
  });
  it('preserves ordered Env/Cmd/Args/options instead of broadly sorting arrays', () => {
    for (const reverse of [(x: ReturnType<typeof inspection>) => x.Config.Env.reverse(), (x: ReturnType<typeof inspection>) => x.Config.Cmd.reverse(), (x: ReturnType<typeof inspection>) => x.Args.reverse()]) {
      const first = inspection(), changed = structuredClone(first); reverse(changed); expect(digest(first)).not.toBe(digest(changed));
    }
  });
  it('ignores explicitly excluded PID/health counters and logs, not stable running/start/restart state', () => {
    const first = inspection();
    const counters = { ...first, State: { ...first.State, Pid: 999, Health: { Status: 'healthy', FailingStreak: 7, Log: [{ Output: 'unrelated-sensitive-log' }] } } };
    expect(digest(first)).toBe(digest(counters));
    expect(JSON.stringify(semanticContainer(counters, key))).not.toContain('unrelated-sensitive-log');
  });
  it('redacts all sensitive values/label names and omits logs/counters from the inspection request', () => {
    const snapshot = JSON.stringify(semanticContainer(inspection(), key));
    for (const secret of ['unrelated-secret', 'TOKEN', 'comma-label', 'one,two', '/full/source', '/protected', 'mutable:tag', 'HostIp']) expect(snapshot).not.toContain(secret);
    expect(invariantInspectTemplate).not.toContain('Health.Log'); expect(invariantInspectTemplate).not.toContain('FailingStreak');
    expect(semanticContainer(inspection(), new Uint8Array(32).fill(8)).invariantHmacSha256).not.toBe(digest(inspection()));
    expect(() => semanticContainer({ ...inspection(), Id: 'truncated' }, key)).toThrow();
  });
});

describe('OPS01 issuance-window accounting', () => {
  const offers = [{ id: 'carry', offered: 99 }, { id: 'first', offered: 100 }, { id: 'tail', offered: 199 }, { id: 'next', offered: 200 }];
  const outcomes = [{ id: 'carry', completed: 110, ok: true }, { id: 'first', completed: 101, ok: true }, { id: 'tail', completed: 205, ok: true }, { id: 'next', completed: 206, ok: true }];
  it('classifies by half-open issuance timestamps, excluding carried-in completions and retaining late tails', () => {
    const result = windowAccounting(offers, outcomes, 100, 200);
    expect(result.offerIds).toEqual(['first', 'tail']); expect(result.offered).toBe(2); expect(result.completedForOffered).toBe(2);
    expect(result.carriedInCompletionIds).toEqual(['carry']); expect(result.completedAfterWindowIds).toEqual(['tail']);
    expect(result.calibratedFixedRate).toBe(false); expect(result.actualOfferedPerSecond).toBe(20);
  });
  it('counts drops/errors/unsettled outcomes against issuance membership, never completion-array deltas', () => {
    const result = windowAccounting(offers, [{ id: 'first', dropped: true, ok: false }], 100, 200);
    expect(result.offered).toBe(2); expect(result.dropsForOffered).toBe(1); expect(result.failuresForOffered).toBe(1); expect(result.unsettledForOffered).toBe(1);
    expect(result.completedForOffered).toBe(0);
  });
  it('requires exactly one outcome for every offered ID, including drops', () => {
    expect(() => assertOfferAccounting(offers, outcomes)).not.toThrow();
    expect(() => assertOfferAccounting(offers, outcomes.slice(1))).toThrow();
    expect(() => assertOfferAccounting(offers, [...outcomes.slice(0, 3), outcomes[0]!])).toThrow();
    expect(() => assertOfferAccounting(offers, [...outcomes.slice(0, 3), { id: 'foreign', ok: true }])).toThrow();
  });
});
