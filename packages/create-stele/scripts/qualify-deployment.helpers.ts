import { createHmac } from 'node:crypto';

export type Target = Readonly<{ id: string; release: string; endpoint: string }>;
export function owned(info: any, id: string, name: string, owner: string, image: string): boolean {
  return /^[a-f0-9]{64}$/.test(id) && /^sha256:[a-f0-9]{64}$/.test(image)
    && info.Id === id && info.Image === image && info.Name === `/${name}`
    && info.Config?.Labels?.['stele.ops01.owner'] === owner;
}
export function selector<T extends Target>(initial: T) {
  let current = Object.freeze({ ...initial });
  return { snapshot: () => current, promote: (next: T, qualified: boolean) => { if (!qualified) throw new Error('Unqualified promotion'); current = Object.freeze({ ...next }); } };
}
export function expected(status: number, body: any, target: Target) { return status === 200 && body?.release === target.release; }

export function canonicalJson(value: unknown): string {
  const canonical = (v: any): any => {
    if (Array.isArray(v)) return v.map(canonical); // Array order is meaningful unless explicitly normalized below.
    if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map(key => [key, canonical(v[key])]));
    return v;
  };
  return JSON.stringify(canonical(value));
}
const unorderedRecords = (value: any) => Array.isArray(value)
  ? [...value].sort((a, b) => canonicalJson(a).localeCompare(canonicalJson(b))) : value;
function portBindings(value: any) {
  return value && Object.fromEntries(Object.entries(value).map(([port, bindings]) => [port, unorderedRecords(bindings)]));
}

// This template never requests Health.Log, counters or unrelated application
// logs. Sensitive Config (including Env), labels and mount options are read only
// into memory, hashed, and never returned in plaintext evidence or command errors.
export const invariantInspectTemplate = '{"Id":{{json .Id}},"Image":{{json .Image}},"Name":{{json .Name}},"Path":{{json .Path}},"Args":{{json .Args}},"Config":{{json .Config}},"HostConfig":{{json .HostConfig}},"Mounts":{{json .Mounts}},"NetworkSettings":{"Ports":{{json .NetworkSettings.Ports}},"Networks":{{json .NetworkSettings.Networks}}},"State":{"Status":{{json .State.Status}},"Running":{{json .State.Running}},"Paused":{{json .State.Paused}},"Restarting":{{json .State.Restarting}},"OOMKilled":{{json .State.OOMKilled}},"Dead":{{json .State.Dead}},"ExitCode":{{json .State.ExitCode}},"StartedAt":{{json .State.StartedAt}},"FinishedAt":{{json .State.FinishedAt}},"HealthStatus":{{if index .State "Health"}}{{json (index .State "Health" "Status")}}{{else}}null{{end}}},"RestartCount":{{json .RestartCount}}}';
export const invariantPolicy = {
  source: 'docker container inspect --format: full actual container/image IDs, full Config, full HostConfig, full Mounts records, structured NetworkSettings.Ports/Networks, stable State and RestartCount',
  normalization: 'Object keys sorted. Only actual Mounts record order, HostConfig.PortBindings and NetworkSettings.Ports binding record order, and network Aliases/DNSNames list order are normalized. All other arrays (including Env, Cmd, Entrypoint, Binds and mount options) preserve order and duplicates. Structured label values are never comma-split.',
  state: 'Preserve Status, Running, Paused, Restarting, OOMKilled, Dead, ExitCode, StartedAt, FinishedAt, HealthStatus, RestartCount. Exclude uptime/display sizes, PID, health logs/failing-streak and runtime counters; no unrelated logs requested.',
  redaction: 'Evidence exposes only full container/image IDs, Running/StartedAt/RestartCount and keyed HMAC-SHA256 component/invariant hashes. Raw unrelated Config/Env, labels, mount source/options, names/args and HostConfig/NetworkSettings are not persisted or printed. One random in-memory key per campaign is never archived; hashes are comparable within that campaign only.',
};
export function semanticContainer(info: any, key: Uint8Array) {
  if (!/^[a-f0-9]{64}$/.test(info.Id) || !/^sha256:[a-f0-9]{64}$/.test(info.Image) || !info.Config || !info.HostConfig || !Array.isArray(info.Mounts) || !info.NetworkSettings || !info.State) throw new Error('Invalid invariant inspect record');
  const networks = info.NetworkSettings.Networks && Object.fromEntries(Object.entries(info.NetworkSettings.Networks).map(([name, entry]: [string, any]) => [name, {
    ...entry, ...(entry.Aliases !== undefined ? { Aliases: unorderedRecords(entry.Aliases) } : {}), ...(entry.DNSNames !== undefined ? { DNSNames: unorderedRecords(entry.DNSNames) } : {}),
  }]));
  const parts = {
    Identity: { Id: info.Id, Image: info.Image, Name: info.Name, Path: info.Path, Args: info.Args },
    Config: info.Config,
    HostConfig: { ...info.HostConfig, PortBindings: portBindings(info.HostConfig.PortBindings) },
    Mounts: unorderedRecords(info.Mounts),
    NetworkSettings: { ...info.NetworkSettings, Ports: portBindings(info.NetworkSettings.Ports), Networks: networks },
    State: {
      ...Object.fromEntries(['Status', 'Running', 'Paused', 'Restarting', 'OOMKilled', 'Dead', 'ExitCode', 'StartedAt', 'FinishedAt'].map(field => [field, info.State[field]])),
      HealthStatus: info.State.HealthStatus ?? info.State.Health?.Status ?? null,
      RestartCount: info.RestartCount,
    },
  };
  const digest = (value: unknown) => createHmac('sha256', key).update(canonicalJson(value)).digest('hex');
  return {
    id: info.Id, imageId: info.Image,
    state: { running: info.State.Running, startedAt: info.State.StartedAt, restartCount: info.RestartCount },
    invariantHmacSha256: digest(parts),
    componentHmacSha256: Object.fromEntries(Object.entries(parts).map(([name, value]) => [name, digest(value)])),
  };
}

export type Offer = { id: string; offered: number };
export type Outcome = { id: string; completed?: number; ok?: boolean; dropped?: boolean };
export function offersInWindow<T extends Offer>(offers: readonly T[], start: number, end: number): T[] {
  return offers.filter(offer => offer.offered >= start && offer.offered < end);
}
export function windowAccounting(offers: readonly Offer[], outcomes: readonly Outcome[], start: number, end: number) {
  const members = offersInWindow(offers, start, end), ids = new Set(members.map(offer => offer.id));
  const selected = outcomes.filter(outcome => ids.has(outcome.id));
  return {
    start, end, membership: '[start, end) by issuance timestamp, independent of completion time',
    offerIds: members.map(offer => offer.id), offered: members.length,
    completedForOffered: selected.filter(outcome => outcome.completed !== undefined).length,
    dropsForOffered: selected.filter(outcome => outcome.dropped).length,
    failuresForOffered: selected.filter(outcome => !outcome.ok).length,
    unsettledForOffered: members.filter(offer => !selected.some(outcome => outcome.id === offer.id)).length,
    carriedInCompletionIds: outcomes.filter(outcome => outcome.completed !== undefined && outcome.completed >= start && outcome.completed < end && offers.some(offer => offer.id === outcome.id && offer.offered < start)).map(outcome => outcome.id),
    completedAfterWindowIds: selected.filter(outcome => outcome.completed !== undefined && outcome.completed >= end).map(outcome => outcome.id),
    nominalOfferedPerSecond: 20, calibratedFixedRate: false,
    actualOfferedPerSecond: end > start ? members.length * 1000 / (end - start) : null,
  };
}
export function assertOfferAccounting(offers: readonly Offer[], outcomes: readonly Outcome[]) {
  const ids = new Set(offers.map(offer => offer.id));
  if (ids.size !== offers.length || outcomes.length !== offers.length || new Set(outcomes.map(outcome => outcome.id)).size !== outcomes.length || outcomes.some(outcome => !ids.has(outcome.id))) throw new Error('Missing/duplicate/foreign offered outcome');
}
