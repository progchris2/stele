import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";

const root = resolve(import.meta.dir, "../../..");
const version: string = (
  await Bun.file(join(root, "packages/core/package.json")).json()
).version;
assert.match(version, /^\d+\.\d+\.\d+$/);
const output = join(root, "dist", version);
const manifest = (await readFile(join(output, "SHA256SUMS"), "utf8")).split(
  "\n",
);
for (const file of ["pilot/main.js", "pilot/Dockerfile"]) {
  const sha = createHash("sha256")
    .update(await readFile(join(output, file)))
    .digest("hex");
  assert.ok(
    manifest.includes(sha + "  " + file),
    "Unverified deployment file " + file,
  );
}

const owner = randomUUID();
const images = new Set<string>(),
  live = new Set<string>();
const evidence: Record<string, unknown>[] = [];
function docker(...args: string[]) {
  const result = spawnSync("docker", args, {
    encoding: "utf8",
    timeout: 90000,
  });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error("Docker " + args[0] + " failed: " + result.stderr);
  return result.stdout.trim();
}
function build(release: string) {
  const image = docker(
    "build",
    "--quiet",
    "--pull=false",
    "--network=none",
    "--build-arg",
    "OWNER=" + owner,
    "--build-arg",
    "RELEASE=" + release,
    join(output, "pilot"),
  );
  assert.match(image, /^sha256:[a-f0-9]{64}$/);
  assert.equal(
    docker(
      "image",
      "inspect",
      "--format",
      '{{index .Config.Labels "stele.ops01.owner"}}',
      image,
    ),
    owner,
  );
  images.add(image);
  return image;
}
function url(id: string, port: string) {
  const endpoint = docker("port", id, port + "/tcp");
  assert.match(endpoint, /^127\.0\.0\.1:\d+$/);
  return "http://" + endpoint;
}
function run(image: string, dependency: "good" | "bad") {
  assert.ok(images.has(image));
  const id = docker(
    "run",
    "--detach",
    "--pull=never",
    "--read-only",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--label",
    "stele.ops01.owner=" + owner,
    "--env",
    "DEPENDENCY=" + dependency,
    "--env",
    "OPS_FIXTURE=0",
    "-p",
    "127.0.0.1::8080",
    "-p",
    "127.0.0.1::8081",
    image,
  );
  assert.match(id, /^[a-f0-9]{64}$/);
  live.add(id);
  assert.equal(
    docker("container", "inspect", "--format", "{{.Image}}", id),
    image,
  );
  return { id, image, business: url(id, "8080"), management: url(id, "8081") };
}
function stop(id: string) {
  assert.ok(live.has(id));
  assert.equal(
    docker(
      "container",
      "inspect",
      "--format",
      '{{index .Config.Labels "stele.ops01.owner"}}',
      id,
    ),
    owner,
  );
  docker("stop", "--time", "12", id);
  const code = docker(
    "container",
    "inspect",
    "--format",
    "{{.State.ExitCode}}",
    id,
  );
  docker("container", "rm", id);
  live.delete(id);
  assert.equal(code, "0", "Expected graceful exit");
}
async function request(url: string) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(1500),
    keepalive: false,
  });
  return {
    status: response.status,
    body: (await response.json()) as { release?: string },
  };
}
async function check(
  instance: ReturnType<typeof run>,
  name: string,
  healthy = true,
) {
  const until = performance.now() + 8000;
  let consecutive = 0;
  while (consecutive < 3) {
    if (performance.now() > until)
      throw new Error("Unexpected readiness for " + name);
    const ready = await request(instance.management + "/health/ready").catch(
      () => undefined,
    );
    consecutive = ready?.status === (healthy ? 200 : 503) ? consecutive + 1 : 0;
    await Bun.sleep(50);
  }
  assert.equal(
    (await request(instance.management + "/health/live")).status,
    200,
  );
  assert.equal(
    (await request(instance.management + "/fixture/state")).status,
    404,
  );
  const hello = await request(instance.business + "/hello");
  assert.equal(hello.status, 200);
  assert.equal(hello.body.release, name);
  evidence.push({
    release: name,
    image: instance.image,
    ready: healthy ? 200 : 503,
    live: 200,
    samples: 3,
  });
}

const failures: unknown[] = [];
try {
  const original = build("A"),
    candidate = build("B");
  assert.notEqual(original, candidate);
  const a = run(original, "good");
  await check(a, "A");
  const bad = run(candidate, "bad");
  await check(bad, "B", false);
  await check(a, "A");
  stop(bad.id);
  const b = run(candidate, "good");
  await check(b, "B");
  stop(a.id);
  const restored = run(original, "good");
  assert.notEqual(restored.id, a.id);
  await check(restored, "A");
  stop(b.id);
  await check(restored, "A");
  stop(restored.id);
} catch (error) {
  failures.push(error);
} finally {
  // IDs and random ownership labels are local to this invocation.
  for (const id of live)
    try {
      stop(id);
    } catch (error) {
      failures.push(error);
    }
  for (const image of images)
    try {
      docker("image", "rm", image);
    } catch (error) {
      failures.push(error);
    }
}
if (failures.length)
  throw new AggregateError(failures, "Deployment qualification failed");
await writeFile(
  join(output, "deployment.json"),
  JSON.stringify({ version, checks: evidence, cleaned: true }, null, 2) + "\n",
);
console.log(
  "Docker deployment passed: unhealthy B refused, healthy B promoted, A recreated, cleanup complete",
);
