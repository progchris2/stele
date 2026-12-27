import { expect, it } from "vitest";
import { verifyRegistryIdentity } from "./registry-identity";
import { verifyRegistrySource } from "./verify-extensions";

const name = "stele-mongodb";
const version = "0.1.0";
const archive = `${name}-${version}.tgz`;
const published = `https://registry.npmjs.org/${name}/-/${archive}`;

it("accepts the npm tarball for the installed version", () => {
  expect(() => verifyRegistrySource(name, version, published)).not.toThrow();
});

it.each([
  undefined,
  "file:../" + archive,
  published.replace("0.1.0", "0.1.1"),
  published.replace("registry.npmjs.org", "example.org"),
])("rejects a missing or substituted npm source (%s)", (resolved) => {
  expect(() => verifyRegistrySource(name, version, resolved)).toThrow(
    /stele-mongodb/,
  );
});

it("blocks an unrelated package even if npm already serves that name", () => {
  const pkg = {name:"stele-upload", repository:{url:"git+https://github.com/progchris2/stele.git"}, maintainers:[{name:"progchris"}]};
  expect(() => verifyRegistryIdentity(pkg.name, pkg)).not.toThrow();
  expect(() => verifyRegistryIdentity(pkg.name, {...pkg, maintainers:[{name:"someone"}]})).toThrow();
  expect(() => verifyRegistryIdentity(pkg.name, {...pkg, repository:{url:"https://github.com/example/example"}})).toThrow();
  expect(() => verifyRegistryIdentity("@progchris/stele-cli", pkg)).toThrow();
});
