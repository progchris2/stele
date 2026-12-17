import { mkdtemp, readFile, writeFile, copyFile, mkdir, readdir, open } from 'node:fs/promises';
import { existsSync, constants } from 'node:fs';
import { tmpdir, cpus } from 'node:os';
import { join, resolve, relative } from 'node:path';
import { createHash, randomUUID, randomBytes } from 'node:crypto';
import { owned, selector, expected, canonicalJson, semanticContainer, invariantInspectTemplate, invariantPolicy, windowAccounting, assertOfferAccounting, type Target } from './qualify-deployment.helpers';
import { deadline } from '../examples/ops-01/lifecycle';

const root = resolve(import.meta.dir, '../../..');
const example = join(root, 'packages/create-stele/examples/ops-01');
const evidence = join(root, 'docs/evidence/ops-01-local-deployment-2026-10-08-r3.json');
const freezePath = evidence.replace('.json', '.freeze.json');
if (existsSync(evidence) || existsSync(freezePath)) throw new Error('R3 evidence already exists; campaign may execute only once');
// Reserve exclusively before preparation so even preparation/freeze failures have evidence.
const evidenceFile = await open(evidence, 'wx');
const base = 'oven/bun@sha256:9114c058aeae42162ee16dd5084b95fe9473970bb6bcb5b232ab1630f0546895';
const owner = `ops01-r3-${randomUUID()}`;
const invariantKey = randomBytes(32); // Never written to evidence or archives.
const cachedBaseId = 'sha256:9114c058aeae42162ee16dd5084b95fe9473970bb6bcb5b232ab1630f0546895';
const artifactDirectory = join(example, 'artifacts-r3');
const now = () => performance.now();
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
type Budget = ReturnType<typeof deadline>;
type Container = { name: string; image: string; id?: string; removed?: boolean };
type Image = { tag: string; id?: string; removed?: boolean };
type Deployment = Target & { managementEndpoint: string; image: string };
const containers: Container[] = [];
const images: Image[] = [];
const report: any = {
  criterion: 'OPS01 local stateless Docker pilot ONLY; not G2 production acceptance', owner,
  wallStarted: new Date().toISOString(), phases: [], offers: [], traffic: [], admissions: [], verifications: [], cleanup: [], status: 'failed',
};
let work = root;
let front: ReturnType<typeof Bun.serve> | undefined;
let trafficRunning = false;
let trafficTask: Promise<void> | undefined;
let phase = 'preparation';
let offeredSequence = 0;

async function run(args: string[], cwd = work, timeout = 10000, budget?: Budget, redactOutput = false): Promise<string> {
  const clock = budget ?? deadline(timeout);
  const limit = clock.remaining(timeout);
  const p = Bun.spawn(args, { cwd, stdout: 'pipe', stderr: 'pipe' });
  let timedOut = false;
  // The race bounds output consumption as well as process exit. A stalled pipe
  // cannot extend a phase; kill is explicit and can never be mistaken for success.
  try {
    return await clock.guard(async () => {
      const [out, err, code] = await Promise.all([
        new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited,
      ]);
      if (code !== 0) throw new Error(redactOutput ? `Sensitive inspection command exited ${code}; output redacted` : `${args.join(' ')} exit ${code}: ${err} ${out}`);
      return out.trim();
    }, limit);
  } catch (error) {
    if (p.exitCode === null) { timedOut = true; p.kill('SIGKILL'); }
    throw new Error(`${args.join(' ')} failed${timedOut ? ' (watchdog SIGKILL)' : ''}`, { cause: error });
  }
}
const docker = (args: string[], budget?: Budget, timeout = 10000, redactOutput = false) => run(['docker', ...args], work, timeout, budget, redactOutput);
async function inspect(id: string, budget?: Budget) {
  const raw = await docker(['container', 'inspect', id], budget, 10000, true);
  try { return JSON.parse(raw)[0]; }
  catch { throw new Error('Invalid owned inspect response; raw output discarded'); }
}
async function verify(c: Container, budget?: Budget) {
  const info = await inspect(c.id ?? c.name, budget);
  if (!owned(info, c.id ?? info.Id, c.name, owner, c.image)) throw new Error(`Container ID/name/owner/immutable-image mismatch: ${c.name}`);
  c.id = info.Id;
  report.verifications.push({ at: now(), phase, id: c.id, expectedImage: c.image, observedImage: info.Image });
  return info;
}
async function semanticInventory(budget?: Budget) {
  const clock = budget ?? deadline(10000);
  const output = await docker(['ps', '-aq', '--no-trunc'], clock);
  const ids = output ? output.split('\n').sort() : [];
  if (ids.some(id => !/^[a-f0-9]{64}$/.test(id))) throw new Error('Invalid full container ID inventory');
  const snapshots = [];
  for (const id of ids) {
    const raw = await docker(['container', 'inspect', '--format', invariantInspectTemplate, id], clock, 10000, true);
    let info: any;
    try { info = JSON.parse(raw); } catch { throw new Error('Invalid sensitive inspect response; raw output discarded'); }
    if (info.Id !== id) throw new Error('Invariant inspection did not match requested exact container ID');
    snapshots.push(semanticContainer(info, invariantKey));
  }
  return snapshots;
}
async function verifyHistorical(budget?: Budget) {
  const clock = budget ?? deadline(10000);
  const audit = report.historicalAudit;
  if (!audit || hash(await clock.guard(() => readFile(resolve(root, audit.path)))) !== audit.sha256) throw new Error('Historical audit manifest changed');
  for (const file of audit.historical) {
    const actual = hash(await clock.guard(() => readFile(resolve(root, file.path))));
    if (actual !== file.sha256) throw new Error(`Historical SHA256 changed: ${file.path}`);
  }
}
async function request(endpoint: string, path: string, options: { budget?: Budget; timeout?: number; method?: string } = {}) {
  const clock = options.budget ?? deadline(options.timeout ?? 1000);
  const timeout = Math.max(1, Math.ceil(clock.remaining(options.timeout ?? 1000)));
  return clock.guard(async () => {
    const response = await fetch(endpoint + path, { method: options.method ?? 'GET', signal: AbortSignal.timeout(timeout) });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  }, timeout);
}
function binding(info: any, port: number): string {
  const bindings = info.NetworkSettings.Ports[`${port}/tcp`];
  if (bindings?.length !== 1 || bindings[0].HostIp !== '127.0.0.1' || !/^\d+$/.test(bindings[0].HostPort)) throw new Error('Unexpected published management/business binding');
  return `http://127.0.0.1:${bindings[0].HostPort}`;
}
async function launch(image: string, name: string, dependency: string): Promise<Deployment> {
  const budget = deadline(10000);
  // Register the exact name BEFORE create. Ambiguous create is recoverable both
  // here and independently during finally, without label-based broad deletion.
  const c: Container = { name, image }; containers.push(c);
  try {
    c.id = await docker(['create', '--name', name, '--label', `stele.ops01.owner=${owner}`, '--pull=never',
      '--read-only', '--tmpfs', '/tmp:rw,noexec,nosuid,size=16m,uid=1000,gid=1000', '--stop-timeout', '10',
      '-p', '127.0.0.1::8080', '-p', '127.0.0.1::8081', '-e', `DEPENDENCY=${dependency}`, '-e', 'OPS_FIXTURE=1', image], budget);
  } catch (createError) {
    try { await verify(c, budget); } catch (recoveryError) { throw new AggregateError([createError, recoveryError], 'Ambiguous create recovery failed; registered for independent cleanup'); }
  }
  await verify(c, budget);
  await docker(['start', c.id!], budget);
  const info = await verify(c, budget);
  const target = { id: c.id!, image: c.image, release: info.Config.Env.find((s: string) => s.startsWith('RELEASE=')).split('=')[1], endpoint: binding(info, 8080), managementEndpoint: binding(info, 8081) };
  report.phases.push({ phase: 'launch', target, image, labels: { 'stele.ops01.owner': owner } });
  return target;
}
async function gate(t: Deployment) {
  const budget = deadline(10000), start = now();
  let consecutive = 0;
  const samples: any[] = [];
  while (true) {
    try { const r = await request(t.managementEndpoint, '/health/ready', { budget }); samples.push({ at: now(), ...r }); consecutive = r.status === 200 ? consecutive + 1 : 0; }
    catch (error) { consecutive = 0; samples.push({ at: now(), error: String(error) }); }
    if (consecutive === 3) {
      const smoke = await request(t.endpoint, '/hello', { budget });
      if (!expected(smoke.status, smoke.body, t)) throw new Error('Smoke identity failed');
      const live = await request(t.managementEndpoint, '/health/live', { budget });
      if (live.status !== 200) throw new Error('Liveness failed');
      report.phases.push({ phase: 'qualified', target: t, elapsedMs: now() - start, samples, smoke, live }); return;
    }
    await budget.guard(() => Bun.sleep(100));
  }
}
async function fixtureState(t: Deployment, budget?: Budget) { return request(t.managementEndpoint, '/fixture/state', { budget }); }
async function hold(t: Deployment) {
  // Deliberately held fixture is the only HTTP exception to the normal 1s request
  // budget; it uses the predeclared 5s drain budget, not ordinary traffic.
  const result = request(t.endpoint, '/fixture/slow', { timeout: 5000 }); void result.catch(() => {});
  const budget = deadline(1000);
  while (true) {
    const state = await fixtureState(t, budget);
    if (state.status === 200 && state.body.entered && !state.body.completed && state.body.resourceAlive && state.body.pending) {
      report.phases.push({ phase: 'held-admitted', target: t, at: now(), state }); return { result };
    }
    await budget.guard(() => Bun.sleep(20));
  }
}
async function drain(t: Deployment, held: Promise<any>) {
  const start = now(), budget = deadline(8000);
  const c = containers.find(c => c.id === t.id)!;
  await verify(c, budget);
  await docker(['kill', '--signal=SIGTERM', t.id], budget);
  const signalCompleted = now();
  let closed: any;
  // Signal delivery is asynchronous; bounded polling proves actual withdrawal.
  while (true) {
    closed = await request(t.managementEndpoint, '/health/ready', { budget });
    if (closed.status === 503) break;
    if (closed.status !== 200) throw new Error('Unexpected readiness during withdrawal');
    await budget.guard(() => Bun.sleep(20));
  }
  const withdrawalObserved = now();
  const state = await fixtureState(t, budget);
  if (state.status !== 200 || state.body.ready || !state.body.resourceAlive || !state.body.pending || state.body.completed) throw new Error('Dependencies not retained while held');
  const release = await request(t.managementEndpoint, '/fixture/release', { budget, method: 'POST' });
  if (release.status !== 200 || !release.body.released) throw new Error('Fixture release failed');
  const result = await budget.guard(() => held);
  const bodyCompleted = now();
  if (!expected(result.status, result.body, t) || !result.body.resourceAlive) throw new Error('Held response incomplete or resource released early');
  while (true) {
    const info = await verify(c, budget);
    if (!info.State.Running) {
      const logs = await docker(['logs', t.id], budget);
      const events = logs.split('\n').flatMap(line => { try { const record = JSON.parse(line); return record.event ? [record] : []; } catch { return []; } });
      const index = (name: string) => events.findIndex((e: any) => e.event === name);
      if (info.State.ExitCode !== 0 || index('slow-handler-settled') < 0 || index('resource-stopped') <= index('slow-handler-settled') || index('management-stopped') <= index('resource-stopped')) throw new Error('Unclean stop or incorrect resource/management order');
      let managementClosed = false;
      try { await request(t.managementEndpoint, '/health/live', { budget }); } catch { managementClosed = true; }
      if (!managementClosed) throw new Error('Management listener remained after exit');
      report.phases.push({ phase: 'drain', target: t, signal: 'SIGTERM', exit: info.State.ExitCode, natural: true, elapsedMs: now() - start, signalCompleted, withdrawalObserved, withdrawalMs: withdrawalObserved - signalCompleted, bodyCompleted, closed, heldState: state, held: result, events, logs, managementClosed });
      return;
    }
    await budget.guard(() => Bun.sleep(50));
  }
}
async function removeStopped(t: Deployment) {
  const c = containers.find(c => c.id === t.id)!;
  const budget = deadline(10000), info = await verify(c, budget);
  if (info.State.Running || info.State.ExitCode !== 0) throw new Error('Cannot remove non-clean stopped deployment');
  await docker(['rm', c.id!], budget); c.removed = true;
  report.phases.push({ phase: 'destroyed-before-rollback', id: c.id, image: info.Image });
}
async function observation(label: string, selected: Deployment) {
  phase = label;
  const start = now(), first = offeredSequence;
  const minimumEnd = start + 1000;
  while (now() < minimumEnd) await Bun.sleep(Math.ceil(minimumEnd - now()));
  report.phases.push({ phase: label, start, end: now(), minimumWindowMs: 1000, selected, offerIdFromInclusive: first, offerIdToExclusive: offeredSequence, membership: '[start, end) by issuance timestamp; counts finalized after all outcomes settle' });
}

try {
  work = await mkdtemp(join(tmpdir(), 'stele-ops01-r3-')); report.work = work;
  const historicalAuditBytes = await readFile(join(example, 'historical-r3-baseline.json'));
  report.historicalAudit = { path: relative(root, join(example, 'historical-r3-baseline.json')), sha256: hash(historicalAuditBytes), historical: JSON.parse(historicalAuditBytes.toString()).historical };
  await verifyHistorical();
  let info: any;
  try { info = JSON.parse(await docker(['info', '--format', '{{json .}}'], undefined, 10000, true)); }
  catch { throw new Error('Docker runtime metadata inspection failed; output redacted'); }
  const safeDockerInfo = Object.fromEntries(['ServerVersion', 'KernelVersion', 'OperatingSystem', 'OSType', 'Architecture', 'NCPU', 'MemTotal', 'Driver', 'CgroupDriver', 'CgroupVersion', 'DefaultRuntime'].map(field => [field, info[field]]));
  report.environment = {
    hostBun: Bun.version, hostPlatform: process.platform, hostArch: process.arch, cpu: cpus()[0]?.model, cpuCount: cpus().length,
    docker: await docker(['version']), dockerInfo: safeDockerInfo, base: JSON.parse(await docker(['image', 'inspect', base]))[0],
    head: await run(['git', 'rev-parse', 'HEAD'], root),
    otherContainersBefore: await semanticInventory(),
  };
  if (report.environment.base.Id !== cachedBaseId || report.environment.base.Os !== 'linux' || report.environment.base.Architecture !== 'arm64') throw new Error('Cached pinned base does not match intended Linux ARM64 image ID');
  await run(['bun', 'pm', 'pack', '--destination', work], join(root, 'packages/core'), 60000);
  const archive = (await readdir(work)).find(n => n.endsWith('.tgz'))!;
  const consumer = join(work, 'consumer'); await mkdir(consumer);
  await writeFile(join(consumer, 'package.json'), JSON.stringify({ private: true, type: 'module', dependencies: { '@stele/core': `file:../${archive}` }, devDependencies: { typescript: '^5.0.0', '@types/bun': 'latest' } }));
  const sourceFiles = ['main.ts', 'lifecycle.ts', 'Dockerfile'];
  for (const file of sourceFiles) await copyFile(join(example, file), join(consumer, file));
  await writeFile(join(consumer, 'tsconfig.json'), JSON.stringify({ compilerOptions: { target: 'ESNext', module: 'ESNext', moduleResolution: 'bundler', strict: true, skipLibCheck: true, types: ['bun'], noEmit: true }, include: ['main.ts', 'lifecycle.ts'] }));
  report.resolution = 'Normal public consumer bun install may resolve npm dependencies; Docker builds network=none pull=false, creates pull=never. No host node_modules copied.';
  await run(['bun', 'install'], consumer, 60000); await run(['bun', 'install', '--frozen-lockfile'], consumer, 60000);
  await run(['bun', 'x', '--no-install', 'tsc', '--noEmit'], consumer, 60000);
  report.consumerTypecheck = 'passed';
  report.compilerVersion = await run(['bun', 'x', '--no-install', 'tsc', '--version'], consumer);
  await run(['bun', 'build', 'main.ts', '--target=bun', '--outfile=main.js'], consumer, 60000);
  const dependencies: any[] = [];
  async function packages(dir: string) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const p = join(dir, entry.name);
      if (entry.name.startsWith('@')) { await packages(p); continue; }
      try { const m = JSON.parse(await readFile(join(p, 'package.json'), 'utf8')); dependencies.push({ name: m.name, version: m.version, manifestSha256: hash(await readFile(join(p, 'package.json'))) }); } catch { /* Not a package directory. */ }
    }
  }
  await packages(join(consumer, 'node_modules')); dependencies.sort((a, b) => a.name.localeCompare(b.name));
  const bytes = async (path: string) => ({ path, sha256: hash(await readFile(path)) });
  report.artifacts = {
    archive: await bytes(join(work, archive)), lock: await bytes(join(consumer, 'bun.lock')), lockContents: await readFile(join(consumer, 'bun.lock'), 'utf8'),
    bundle: await bytes(join(consumer, 'main.js')), dependencies,
    source: await Promise.all(sourceFiles.map(file => bytes(join(example, file)))),
    driver: await bytes(import.meta.path), helpers: await bytes(join(import.meta.dir, 'qualify-deployment.helpers.ts')),
  };
  await mkdir(artifactDirectory); // Refuse an existing archive directory.
  const archiveFiles = [
    { source: join(work, archive), name: archive },
    { source: join(consumer, 'bun.lock'), name: 'bun.lock' },
    { source: join(consumer, 'main.js'), name: 'main.js' },
    { source: join(consumer, 'package.json'), name: 'consumer.package.json' },
    { source: join(consumer, 'tsconfig.json'), name: 'consumer.tsconfig.json' },
    ...sourceFiles.map(file => ({ source: join(consumer, file), name: file.endsWith('.ts') ? `${file}.txt` : file })),
    { source: import.meta.path, name: 'qualify-deployment.ts.txt' },
    { source: join(import.meta.dir, 'qualify-deployment.helpers.ts'), name: 'qualify-deployment.helpers.ts.txt' },
  ];
  report.artifacts.retained = [];
  for (const file of archiveFiles) {
    const destination = join(artifactDirectory, file.name);
    await copyFile(file.source, destination, constants.COPYFILE_EXCL);
    const source = await bytes(file.source), retained = await bytes(destination);
    if (source.sha256 !== retained.sha256) throw new Error('Retained archive hash mismatch');
    report.artifacts.retained.push({ path: relative(root, destination), sha256: retained.sha256, bytes: (await readFile(destination)).length });
  }
  await writeFile(join(artifactDirectory, 'manifest.json'), JSON.stringify(report.artifacts.retained, null, 2) + '\n', { flag: 'wx' });
  for (const release of ['A', 'B']) {
    const image: Image = { tag: `${owner}:${release.toLowerCase()}` }; images.push(image);
    await run(['docker', 'build', '--pull=false', '--network=none', '--build-arg', `RELEASE=${release}`, '--build-arg', `OWNER=${owner}`, '-t', image.tag, '.'], consumer, 60000);
    const info = JSON.parse(await docker(['image', 'inspect', image.tag]))[0];
    if (info.Config.Labels['stele.ops01.owner'] !== owner) throw new Error('Image owner mismatch'); image.id = info.Id;
  }
  report.images = await Promise.all(images.map(async image => JSON.parse(await docker(['image', 'inspect', image.id!]))[0]));
  const freeze = {
    wall: new Date().toISOString(), owner, environment: report.environment, artifacts: report.artifacts, images: report.images,
    protocol: {
      requestMs: 1000, readinessMs: 10000, consecutiveReady: 3, drainMs: 5000, shutdownMs: 8000, dockerGraceSeconds: 10, cleanupMs: 25000,
      offeredPerSecond: 20, cap: 8, windowsMs: 1000, sampleResolutionMs: 50,
            pacing: 'Nominal paced 20/s, not calibrated fixed-rate or exactly twenty offers per window. Every ID registered at issuance; half-open timestamp membership, including tails and excluding carried-in completions.',
            unrelatedContainerGuard: invariantPolicy,
            ownedContainerGuard: 'Register intended immutable image ID before create; every ambiguity recovery/start/stop/removal verifies full ID, exact name, structured owner label and Image ID.',
            cachedBaseGuard: { reference: base, intendedImageId: cachedBaseId },
            historicalGuard: report.historicalAudit,
      management: 'Dedicated container 8081 and dynamic 127.0.0.1 host binding; shared Dependency probe class and synchronous lifecycle readiness withdrawal; management closes LAST.',
      fixture: 'Local qualification only: business /fixture/slow has 5s held/drain budget; management GET state and POST release unauthenticated, absent with OPS_FIXTURE=0. No production administration guarantee.',
      stableTarget: 'All offered requests complete 200 with selected admission snapshot release; zero errors/drops/wrong identities.',
      transition: 'Old identity legitimate only for immutable target captured by frontdoor at admission; trace admission ID and exact endpoint.',
      scenario: ['A gate and full stable window', 'bad B management live200 ready503 refuses preserves exact A', 'good B same immutable image gate3+hello', 'hold A before promotion B; withdraw503 resources retained release body complete natural exit0 management close last', 'destroy A container; recreate A original retained image gate smoke; hold B switch A drain identically', 'full restored A window then cleanup'],
      limits: 'Local stateless only, no secrets DB data rollback DI lifecycle or G2 acceptance claims. Nominal paced traffic, not a calibrated load benchmark.',
    },
  };
  await writeFile(freezePath, JSON.stringify(freeze, null, 2) + '\n', { flag: 'wx' });
  const a = await launch(images[0].id!, `${owner}-a`, 'good'); await gate(a);
  const select = selector(a);
  front = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req) {
    const target = select.snapshot(); // Atomic selection before ANY await.
    const admission = { id: new URL(req.url).searchParams.get('request'), target, admitted: now(), phase };
    report.admissions.push(admission);
    try {
      const response = await request(target.endpoint, new URL(req.url).pathname);
      return Response.json({ ...response.body, selected: target, admissionId: admission.id }, { status: response.status });
    } catch (error) { return Response.json({ admissionId: admission.id, selected: target, error: String(error) }, { status: 502 }); }
  } });
  const endpoint = `http://127.0.0.1:${front.port}`;
  trafficRunning = true;
  trafficTask = (async () => {
    let active = 0;
    const pending = new Set<Promise<void>>();
    while (trafficRunning) {
      const offered = now(), id = String(offeredSequence++), offeredPhase = phase;
      report.offers.push({ id, offered, phase: offeredPhase, inFlightBefore: active, frontdoorEndpoint: endpoint });
      if (active >= 8) report.traffic.push({ id, offered, phase: offeredPhase, dropped: true, ok: false });
      else {
        active++;
        const p = (async () => {
          try {
            const r = await request(endpoint, `/hello?request=${id}`);
            const admission = report.admissions.find((entry: any) => entry.id === id);
            report.traffic.push({ id, offered, phase: offeredPhase, completed: now(), status: r.status, release: r.body?.release, selected: admission?.target,
              ok: !!admission && r.body?.admissionId === id && expected(r.status, r.body, admission.target) && JSON.stringify(r.body.selected) === JSON.stringify(admission.target) });
          } catch (error) { report.traffic.push({ id, offered, phase: offeredPhase, error: String(error), ok: false }); }
          finally { active--; }
        })();
        pending.add(p); void p.finally(() => pending.delete(p));
      }
      await Bun.sleep(50);
    }
    await Promise.all(pending);
  })();
  await observation('stable-A', a);
  phase = 'bad-B';
  const bad = await launch(images[1].id!, `${owner}-bad`, 'bad');
  const badBudget = deadline(10000);
  let live: any, ready: any;
  while (true) {
    try { live = await request(bad.managementEndpoint, '/health/live', { budget: badBudget }); ready = await request(bad.managementEndpoint, '/health/ready', { budget: badBudget }); break; }
    catch { await badBudget.guard(() => Bun.sleep(50)); }
  }
  if (live.status !== 200 || ready.status !== 503) throw new Error('Bad candidate probe contract');
  try { select.promote(bad, false); } catch { /* Intentional refusal. */ }
  if (select.snapshot().id !== a.id || !(await verify(containers.find(c => c.id === a.id)!)).State.Running) throw new Error('Bad B changed A');
  report.phases.push({ phase: 'bad-refused', live, ready, preserved: a, image: images[1].id });
  await verify(containers.find(c => c.id === bad.id)!);
  await docker(['kill', '--signal=SIGTERM', bad.id]);
  const b = await launch(images[1].id!, `${owner}-b`, 'good'); await gate(b);
  const heldA = await hold(a); phase = 'switch-B'; const switchB = now(); select.promote(b, true);
  report.phases.push({ phase, at: switchB, selected: b }); await drain(a, heldA.result);
  await removeStopped(a); // A is destroyed, not merely kept idle for rollback.
  await observation('stable-B', b);
  phase = 'rollback-preparation';
  const restored = await launch(images[0].id!, `${owner}-restored`, 'good'); await gate(restored);
  const heldB = await hold(b); phase = 'rollback-switch-A'; const switchA = now(); select.promote(restored, true);
  report.phases.push({ phase, at: switchA, selected: restored, originalImage: images[0].id, originalContainerDestroyed: containers.find(c => c.id === a.id)!.removed });
  await drain(b, heldB.result);
  await observation('restored-A', restored);
  const smoke = await request(restored.endpoint, '/hello');
  if (!expected(smoke.status, smoke.body, restored)) throw new Error('Restored smoke failed');
  report.phases.push({ phase: 'restored-smoke', target: restored, smoke });
  trafficRunning = false; await trafficTask;
  assertOfferAccounting(report.offers, report.traffic);
  report.trafficWindows = report.phases.filter((window: any) => window.minimumWindowMs).map((window: any) => ({
    phase: window.phase, selected: window.selected, offerIdFromInclusive: window.offerIdFromInclusive, offerIdToExclusive: window.offerIdToExclusive,
    ...windowAccounting(report.offers, report.traffic, window.start, window.end),
  }));
  for (const window of report.trafficWindows) {
    const issuedIds = Array.from({ length: window.offerIdToExclusive - window.offerIdFromInclusive }, (_, index) => String(window.offerIdFromInclusive + index));
    if (canonicalJson(issuedIds) !== canonicalJson(window.offerIds) || window.end - window.start < 1000 || !window.offered || window.failuresForOffered || window.unsettledForOffered) throw new Error('Stable window issuance/membership/response failure');
  }
  if (report.traffic.some((sample: any) => sample.ok !== true)) throw new Error('Traffic error/drop/wrong snapshot identity');
  report.switches = [switchB, switchA].map(at => {
    const after = report.traffic.filter((s: any) => s.offered >= at).sort((x: any, y: any) => x.offered - y.offered);
    const first = after.find((s: any) => s.ok);
    return { switchAt: at, firstSuccessCompleted: first?.completed, sampledRecoveryMs: first ? first.completed - at : null, failedOfferedAfterSwitch: after.filter((s: any) => !s.ok).length };
  });
  report.status = 'passed';
} catch (error) {
  report.failure = { message: String(error), stack: error instanceof Error ? error.stack : undefined, cause: error instanceof Error ? String(error.cause ?? '') : undefined, phase };
  console.error(error);
} finally {
  // One monotonic 25s budget bounds every operation/output, including ambiguity
  // recovery, traffic settlement and final absence checks. Independent removals
  // continue after stop errors, but NEVER bypass full-ID/name/label verification.
  const cleanupStart = now(), budget = deadline(25000);
  trafficRunning = false;
  const capture = async (label: string, task: () => Promise<void>) => {
    try { await budget.guard(task); }
    catch (error) { report.cleanup.push({ operation: label, error: String(error) }); report.status = 'failed'; }
  };
  await capture('frontdoor', async () => { if (trafficTask) await trafficTask; if (front) await front.stop(true); });
  await Promise.all(containers.filter(c => !c.removed).map(c => capture(c.name, async () => {
    const info = await verify(c, budget);
    if (info.State.Running) {
      await capture(`stop:${c.id}`, async () => {
        // Release only explicit local fixture work, to avoid manufacturing a
        // passing drain. Cleanup still records original phase failure separately.
        const mgmt = binding(info, 8081);
        await request(mgmt, '/fixture/release', { method: 'POST', budget }).catch(() => {});
        await docker(['stop', '--timeout', '10', c.id!], budget, 12000);
      });
    }
    const stopped = await verify(c, budget);
    report.cleanup.push({ id: c.id, exit: stopped.State.ExitCode, forced: stopped.State.ExitCode === 137, running: stopped.State.Running });
    if (stopped.State.Running || stopped.State.ExitCode !== 0) report.status = 'failed';
    if (!stopped.State.Running) { await docker(['rm', c.id!], budget); c.removed = true; }
  })));
  await Promise.all(images.map(image => capture(image.tag, async () => {
    const info = JSON.parse(await docker(['image', 'inspect', image.id ?? image.tag], budget))[0];
    if ((image.id && info.Id !== image.id) || info.Config.Labels['stele.ops01.owner'] !== owner || info.Id === report.environment?.base?.Id) throw new Error('Image ownership mismatch');
    image.id = info.Id;
    await docker(['image', 'rm', image.id!], budget); image.removed = true;
  })));
  await capture('owned-absence', async () => {
    report.remainingOwned = await docker(['ps', '-aq', '--filter', `label=stele.ops01.owner=${owner}`], budget);
    report.remainingOwnedImages = await docker(['image', 'ls', '-q', '--filter', `label=stele.ops01.owner=${owner}`], budget);
    if (report.remainingOwned || report.remainingOwnedImages) throw new Error('Owned resources remain');
  });
  await capture('unrelated-semantic-inventory', async () => {
    report.otherContainersAfter = await semanticInventory(budget);
    report.unrelatedContainerGuard = { policy: invariantPolicy, matched: canonicalJson(report.otherContainersAfter) === canonicalJson(report.environment?.otherContainersBefore) };
    if (!report.unrelatedContainerGuard.matched) throw new Error('Unrelated semantic container invariants changed');
  });
  await capture('cached-base', async () => {
    report.baseAfter = JSON.parse(await docker(['image', 'inspect', base], budget))[0].Id;
    report.basePreserved = report.baseAfter === cachedBaseId && report.environment?.base?.Id === cachedBaseId;
    if (!report.basePreserved) throw new Error('Intended cached base image ID changed or disappeared');
  });
  await capture('historical-hashes', async () => {
    await verifyHistorical(budget);
    report.historicalHashesPreserved = true;
  });
  report.cleanupMs = now() - cleanupStart;
  report.trafficWindows ??= report.phases.filter((window: any) => window.minimumWindowMs).map((window: any) => ({ phase: window.phase, ...windowAccounting(report.offers, report.traffic, window.start, window.end) }));
  report.ownedContainers = containers;
  const issuanceGaps = report.offers.slice(1).map((offer: any, index: number) => offer.offered - report.offers[index].offered);
  report.pacing = { nominalOfferedPerSecond: 20, calibratedFixedRate: false, targetIntervalMs: 50, measuredIssuanceGaps: { count: issuanceGaps.length, minimumMs: issuanceGaps.length ? Math.min(...issuanceGaps) : null, maximumMs: issuanceGaps.length ? Math.max(...issuanceGaps) : null, meanMs: issuanceGaps.length ? issuanceGaps.reduce((sum: number, gap: number) => sum + gap, 0) / issuanceGaps.length : null } };
  report.wallFinished = new Date().toISOString();
  report.trafficSummary = { offered: report.offers.length, outcomes: report.traffic.length, completed: report.traffic.filter((s: any) => s.completed !== undefined).length, errors: report.traffic.filter((s: any) => !s.ok && !s.dropped).length, dropped: report.traffic.filter((s: any) => s.dropped).length, wrongIdentity: report.traffic.filter((s: any) => s.status === 200 && s.selected?.release !== s.release).length };
  report.timing = 'Elapsed timing uses only host driver performance.now; wall times diagnostic. Nominal 50ms offered sampling, not continuous availability proof. No observed failure means unavailable interval is unresolved below sampling gaps, not mathematically zero.';
  // Evidence output has its own finite watchdog and cannot be skipped by Docker
  // cleanup failures or an expired cleanup budget. It cannot turn failure to pass.
  try { await deadline(1000).guard(async () => { await evidenceFile.writeFile(JSON.stringify(report, null, 2) + '\n'); await evidenceFile.sync(); }); }
  finally { await deadline(1000).guard(() => evidenceFile.close()); }
}
console.log(JSON.stringify({ status: report.status, evidence, work, failure: report.failure, traffic: report.trafficSummary, cleanupMs: report.cleanupMs }));
if (report.status !== 'passed') process.exitCode = 1;
