import assert from "node:assert/strict";

export function verifyRegistryIdentity(
  name: string,
  metadata: { name?: string; repository?: {url?: string}; maintainers?: Array<{name: string}> },
) {
  assert.equal(metadata.name, name);
  assert.equal(metadata.repository?.url, "git+https://github.com/progchris2/stele.git");
  assert(metadata.maintainers?.some((user) => user.name === "progchris"),
    "Check npm ownership before staging " + name);
}

if (import.meta.main) {
  const name = process.argv[2];
  assert(name, "Missing npm package");
  const response = await fetch("https://registry.npmjs.org/" + encodeURIComponent(name), {
    signal: AbortSignal.timeout(30_000),
  });
  assert.equal(response.status, 200);
  verifyRegistryIdentity(name, await response.json() as Parameters<typeof verifyRegistryIdentity>[1]);
}
