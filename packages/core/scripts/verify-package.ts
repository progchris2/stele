import { rejects } from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  lstat,
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { packTooling, tooling, toolingArchives } from "./tooling-archives";
import {
  createDocSnippetConsumers,
  readLiteralSnippet,
} from "./doc-snippet-consumer";

type PackageManifest = Readonly<{
  exports: Readonly<Record<string, string>>;
}>;

const packageRoot = join(import.meta.dir, "..");
const args = process.argv.slice(2);
if (
  args.length !== 0 &&
  (args.length !== 2 || args[0] !== "--evidence" || !args[1])
) {
  throw new Error(
    "Usage: bun run scripts/verify-package.ts [--evidence <path>]",
  );
}
const evidencePath = args[1] ? resolve(args[1]) : undefined;
if (evidencePath) {
  try {
    await lstat(evidencePath);
    throw new Error(`Refusing to overwrite existing evidence: ${evidencePath}`);
  } catch (error) {
    if (
      !(error instanceof Error) ||
      !("code" in error) ||
      error.code !== "ENOENT"
    )
      throw error;
  }
}
const sha256 = (source: string | Buffer) =>
  createHash("sha256").update(source).digest("hex");
const readinessSource = await readFile(
  join(import.meta.dir, "readiness-consumer.ts.txt"),
  "utf8",
);
const logSource = await readFile(
  join(import.meta.dir, "log-consumer.ts.txt"),
  "utf8",
);
const httpSource = await readFile(
  join(import.meta.dir, "http-consumer.ts.txt"),
  "utf8",
);
const injectionSource = await readFile(
  join(import.meta.dir, "inject-consumer.ts.txt"),
  "utf8",
);
const validationSource = await readFile(
  join(import.meta.dir, "validation-consumer.ts.txt"),
  "utf8",
);

function run(
  command: string,
  args: string[],
  cwd: string,
  capture = false,
  env = process.env,
): string {
  const result = spawnSync(command, args, {
    cwd,
    env,
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
    timeout: 120_000,
    // Enforce timeout even if the direct child ignores SIGTERM; not a process-tree guarantee.
    killSignal: "SIGKILL",
  });

  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed with exit code ${result.status}: ${result.stderr ?? ""}`,
    );
  }

  return result.stdout ?? "";
}

function parseManifest(source: string): PackageManifest {
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch (error) {
    throw new Error("Core package manifest is not valid JSON", {
      cause: error,
    });
  }

  if (
    typeof value !== "object" ||
    value === null ||
    !("exports" in value) ||
    typeof value.exports !== "object" ||
    value.exports === null ||
    !Object.values(value.exports).every((target) => typeof target === "string")
  ) {
    throw new Error("Core package manifest must declare string export targets");
  }

  return { exports: value.exports as Record<string, string> };
}

function verifyArchive(files: string[], manifest: PackageManifest): void {
  const required = new Set([
    "package/package.json",
    "package/README.md",
    "package/LICENSE",
    ...Object.values(manifest.exports).map(
      (target) => `package/${target.replace(/^\.\//, "")}`,
    ),
  ]);
  const missing = [...required].filter((file) => !files.includes(file));
  if (missing.length > 0) {
    throw new Error(`Package archive is missing: ${missing.join(", ")}`);
  }

  const forbidden = files.filter(
    (file) =>
      file.includes("/__tests__/") ||
      /\/(?:kernel|routes-loader|production-environment|legacy-route-label|application-container)\.ts$/.test(
        file,
      ) ||
      file.includes("/integration-tests/") ||
      file.includes("/scripts/") ||
      file.endsWith("/eslint.config.ts") ||
      file.endsWith("/tsconfig.json") ||
      file.endsWith("/bunfig.toml"),
  );
  if (forbidden.length > 0) {
    throw new Error(
      `Package archive contains development files: ${forbidden.join(", ")}`,
    );
  }
}

const consumerPackage = {
  name: "stele-package-smoke",
  private: true,
  type: "module",
  scripts: {
    typecheck: "tsc --noEmit",
  },
  dependencies: {
    "stele-core": "file:../stele-core.tgz",
  },
  overrides: toolingArchives(".."),
  devDependencies: {
    "@types/bun": "latest",
    typescript: "^5.0.0",
  },
};

const consumerTsconfig = {
  compilerOptions: {
    target: "ESNext",
    module: "ESNext",
    moduleResolution: "bundler",
    strict: true,
    exactOptionalPropertyTypes: true,
    noUncheckedIndexedAccess: true,
    types: ["bun"],
    skipLibCheck: true,
  },
  include: ["*.ts"],
};

const consumerSource = `
import { throws } from "node:assert/strict";
import * as stele from "stele-core";
import { defineConfig, type SteleConfig } from "stele-core/cli";
import { CleanupScheduler } from "stele-core/scheduler";
throws(() => Bun.resolveSync("stele-transport", import.meta.dir), { code: "ERR_MODULE_NOT_FOUND" });
throws(() => Bun.resolveSync("stele-sse", import.meta.dir), { code: "ERR_MODULE_NOT_FOUND" });
throws(() => Bun.resolveSync("stele-websocket", import.meta.dir), { code: "ERR_MODULE_NOT_FOUND" });
throws(() => Bun.resolveSync("stele-events", import.meta.dir), { code: "ERR_MODULE_NOT_FOUND" });
throws(() => Bun.resolveSync("stele-cqrs", import.meta.dir), { code: "ERR_MODULE_NOT_FOUND" });
// @ts-expect-error Core alone must not supply CQRS types.
type NoCqrs = typeof import("stele-cqrs");
throws(() => Bun.resolveSync("stele-tcp", import.meta.dir), { code: "ERR_MODULE_NOT_FOUND" });
throws(() => Bun.resolveSync("stele-tcp/client", import.meta.dir), { code: "ERR_MODULE_NOT_FOUND" });
throws(() => Bun.resolveSync("stele-udp", import.meta.dir), { code: "ERR_MODULE_NOT_FOUND" });
throws(() => Bun.resolveSync("stele-udp/client", import.meta.dir), { code: "ERR_MODULE_NOT_FOUND" });
for (const name of ["stele-grpc", "stele-grpc/client", "@connectrpc/connect-node", "@connectrpc/connect", "@bufbuild/protobuf"])
  throws(() => Bun.resolveSync(name, import.meta.dir), { code: "ERR_MODULE_NOT_FOUND" });
// @ts-expect-error Core alone must not supply gRPC listener types.
type NoGrpc = typeof import("stele-grpc");
// @ts-expect-error Core alone must not supply gRPC client types.
type NoGrpcClient = typeof import("stele-grpc/client");
// @ts-expect-error Core alone must not supply UDP listener types.
type NoUdp = typeof import("stele-udp");
// @ts-expect-error Core alone must not supply UDP client types.
type NoUdpClient = typeof import("stele-udp/client");
if (!(CleanupScheduler.prototype instanceof stele.Service)) throw new Error("Missing scheduler service");
defineConfig({simulation:{comparison:{cleanupSchedule:{dailyAtUtc:"03:15"}}}});
defineConfig({simulation:{comparison:{cleanupSchedule:{everyMinutes:60, persistence:"all", allDialects:true}}}});
defineConfig({simulation:{comparison:{cleanupSchedule:{everyMinutes:60, distributedLock:{namespace:"api-prod",backend:"postgres",scope:"per-server"}}}}});
const settings: SteleConfig = defineConfig({architecture:"module", persistence:"memory",templates:".stele/templates"});
defineConfig({ persistence: "orm", drivers: ["orm", "mongodb"] });
defineConfig({simulation:{required:true,fixtures:"tests/migration-fixtures.json",servers:{postgres:"postgres://localhost/test"}}});
defineConfig({simulation:{sampling:{sources:{sqlite:"sqlite://sample.sqlite"},rules:{users:{id:"uuid",email:"email"}},references:{"posts.owner":"users._id"}}}});
defineConfig({simulation:{comparison:{baseline:"baseline.json",maxUnresolvedReferences:0,severity:{schema:"critical"},engines:{postgres:{durationIncreasePercent:15}}}}});
defineConfig({drivers:["database"], mappings:[{source:"src/Inventory.ts", entity:"Stock", table:"stocks", drivers:["database"], columns:{quantity:"stock_count"}}]});
if (settings.architecture !== "module") throw new Error("Missing CLI config");
if (false) {
  // @ts-expect-error Unknown architecture
  defineConfig({ architecture:"unsupported" });
  // @ts-expect-error Unknown storage driver
  defineConfig({ persistence:"invalid" });
  // @ts-expect-error Choose a single cleanup cadence
  defineConfig({ simulation:{comparison:{cleanupSchedule:{dailyAtUtc:"03:15", everyMinutes:60}}} });
  // @ts-expect-error A distributed lock requires a stable namespace
  defineConfig({simulation:{comparison:{cleanupSchedule:{everyMinutes:60, distributedLock:{backend:"mongodb"}}}}});
  // @ts-expect-error SQLite is local only
  defineConfig({simulation:{comparison:{cleanupSchedule:{everyMinutes:60, distributedLock:{namespace:"api-prod",backend:"sqlite"}}}}});
  // @ts-expect-error Only persistent drivers can be selected here
  defineConfig({ drivers:["invalid"] });
}
import {
  Application, Controller, HttpContext, RouteGroup, Router, Service, Module,
  type RouteParams, type Component, type Middleware, type Guard,
} from "stele-core";
const classes = ["Application","ConfigService","Controller","Guard","HttpContext","HttpException","InMemoryLoggerAdapter","Logger","Metrics","Middleware","Module","Next","OperationError","OperationHandler","OperationPolicy","PinoLoggerAdapter","Probe","QuotaStore","RouteGroup","Router","Service","ServiceOverride","StreamHandler","Token","UpgradeHandshake","Validator"] as const;
const helpers = ["assertCoreCompatibility", "isCompatibleCoreVersion", "bind", "factory", "operation", "streamOperation", "value"] as const;
const exported = [...classes, ...helpers, "STELE_EXTENSION_API_VERSION"];
if (stele.STELE_EXTENSION_API_VERSION !== 1) throw new Error("Unexpected extension API version");
if (Object.keys(stele).sort().join() !== exported.sort().join() ||
    !classes.every(name => Function.prototype.toString.call(stele[name]).startsWith("class ")) ||
    !helpers.every(name => typeof stele[name] === "function")) {
  throw new Error("The runtime surface must contain only the reviewed classes, helpers and extension API version");
}
class EchoStream extends stele.StreamHandler<string, string> {
  async handle(call: stele.OperationStream<string, string>) {
    for await (const text of call.input) await call.send(text);
  }
}
const stream: stele.StreamBinding<string, string> = stele.streamOperation({
  name: "echo", parse: String, handler: EchoStream, access: "public",
});
if (!stream.stream || !Object.isFrozen(stream)) throw new Error("Missing stream binding");
if (false) {
  // @ts-expect-error A stream must explicitly declare access.
  stele.streamOperation({ name: "missing", parse: String, handler: EchoStream });
  const legacy: stele.TransportHost = {
    mode: "memory", signal: new AbortController().signal, draining: new AbortController().signal,
    async dispatch() {}, fatal() {},
  };
  // @ts-expect-error Existing hosts can omit stream dispatch.
  await legacy.dispatchStream("echo", { input: (async function* () {})(), async send() {} });
}
const prefix = new stele.Token<string>("prefix");
const label = new stele.Token<string>("label");
class FormatId {
  constructor(readonly label: string) {}
  get(id: string) { return { id: this.label + id }; }
}
class UserService extends Service {
  static readonly inject = [FormatId] as const;
  constructor(private readonly format: FormatId) { super(); }
  get(id: string) { return this.format.get(id); }
}
class Users extends Controller {
  static readonly inject = [UserService] as const;
  constructor(private readonly service: UserService) { super(); }
  show(ctx: HttpContext<"/:id/:tab?/*rest">) {
    const rest: string = ctx.params.rest;
    const tab: string | undefined = ctx.params.tab;
    // @ts-expect-error Optional segments require narrowing.
    const required: string = ctx.params.tab;
    // @ts-expect-error Unknown parameter
    ctx.params.missing;
    return this.service.get(ctx.params.id);
  }
}
class Routes extends RouteGroup {
  override readonly prefix = "/users";
  register(router: Router) {
    router.get("/:id/:tab?/*rest", Users, "show");
    if (false) {
      // @ts-expect-error No callback handler
      router.get("/", () => new Response());
      // @ts-expect-error Action name must exist
      router.get("/:id", Users, "missing");
      // @ts-expect-error Wrong parameter names for action
      router.get("/:wrong", Users, "show");
      // @ts-expect-error A controller must extend Controller
      router.get("/", class Plain { show(){return "invalid";} }, "show");
      // @ts-expect-error An instance is not a class
      router.get("/", new Users(new UserService(new FormatId(""))), "show");
      // @ts-expect-error Missing mandatory parameter
      const missing: RouteParams<"/users/:id"> = {};
      // @ts-expect-error No object modules
      const mod: Component<Module> = {};
      // @ts-expect-error No plain service classes
      const svc: Component<Service> = class PlainService {};
      // @ts-expect-error No functional middleware
      const fn: Component<Middleware> = async () => new Response();
      // @ts-expect-error No structural guard
      const guard: Component<Guard> = class {allows(){return true;}};
      // @ts-expect-error No functional override
      new stele.ServiceOverride(UserService, () => new UserService());
      // @ts-expect-error No structural controller
      const plain: Component<Controller> = class { show() {return 1;} };
      // @ts-expect-error No functional route groups
      const group: Component<RouteGroup> = () => ({});
      // @ts-expect-error No functional validation
      router.get("/:id/:tab?/*rest", Users, "show", {validator: () => true});
      // @ts-expect-error No callback-based log collector
      new stele.InMemoryLoggerAdapter("info", () => {});
      // @ts-expect-error Quota stores must be service classes
      const quota: Component<stele.QuotaStore> = class {consume() { return 0; }};
      // @ts-expect-error No functional probes
      const probe: Component<stele.Probe> = () => true;
      // @ts-expect-error The raw kernel is no longer public
      stele.Kernel;
      // @ts-expect-error Retired subpath
      awaitImport(import("stele-core/testing"));
    }
  }
}
function awaitImport(value: Promise<unknown>) { return value; }
class UsersModule extends Module {override readonly groups = [Routes];}
class App extends Application {
  get selectedDriver() { return this.providerConfig.get("PERSISTENCE_DRIVER", "memory"); }
  override readonly modules = [UsersModule];
  override readonly providers = [
    stele.bind(FormatId, FormatId, [label]).transient(),
    stele.factory(label, (text, ctx) => ctx.method === "GET" ? text.toUpperCase() : text, [prefix, HttpContext]).request(),
    stele.value(prefix, "id-"),
  ];
}
class Fake extends UserService {}
const app = new App({overrides: [new stele.ServiceOverride(UserService, Fake)]});
const catalog = await app.inspect();
if (catalog.routes[0]?.controller !== "Users") throw new Error("Missing controller metadata");
await app.start();
try {
  const response = await app.fetch(new Request("http://test/users/one"));
  if ((await response.json() as {id: string}).id !== "ID-one") throw new Error("Typed action failed");
} finally {await app.stop();}
for (const name of ["Kernel","Server","defineRoute","withValidation","createKernelApp","createTestApplication","Container"]) {
  if (name in stele) throw new Error("Unexpected public API " + name);
}
for (const subpath of ["kernel", "server", "testing", "router", "http", "DI/application-container"]) {
  const exposed = await import("stele-core/" + subpath).then(() => true, () => false);
  if (exposed) throw new Error("Unexpected public subpath " + subpath);
}
console.log("class-only package smoke passed");
`;

const experimental = new Set([
  "stele-transport",
  "stele-sse",
  "stele-websocket",
  "stele-events",
  "stele-tcp",
  "stele-udp",
  "stele-grpc",
  "stele-cqrs",
]);

// Inspect the archived identities, including renamed or pre-existing files.
async function checkCandidates(stage: string) {
  for (const file of await readdir(stage)) {
    if (!file.endsWith(".tgz")) continue;
    const json = run("tar", ["-xOf", resolve(stage, file), "package/package.json"], packageRoot, true);
    const manifest = JSON.parse(json);
    if (manifest.private || experimental.has(manifest.name))
      throw new Error("Private package in release candidates: " + file);
  }
}

// Keep the core-only consumer independent of optional extensions.
async function verifyExtensionPackage(
  tempRoot: string,
  name:
    | "stele-database"
    | "stele-orm"
    | "stele-mongodb"
    | "stele-auth"
    | "stele-upload"
    | "stele-redis"
    | "stele-transport"
    | "stele-sse"
    | "stele-websocket"
    | "stele-events"
    | "stele-tcp"
    | "stele-udp"
    | "stele-grpc"
    | "stele-cqrs",
) {
  const root = join(packageRoot, "..", name);
  const manifest = JSON.parse(
    await readFile(join(root, "package.json"), "utf8"),
  );
  if (manifest.name !== name || !/^\d+\.\d+\.\d+$/.test(manifest.version))
    throw new Error("Unexpected extension package identity: " + name);
  const archive = join(tempRoot, name + ".tgz");
  run(
    "bun",
    ["pm", "pack", "--filename", archive, "--ignore-scripts", "--quiet"],
    root,
  );
  verifyArchive(
    run("tar", ["-tzf", archive], root, true).split("\n"),
    parseManifest(
      run("tar", ["-xOf", archive, "package/package.json"], root, true),
    ),
  );
  const dir = join(tempRoot, name);
  await mkdir(dir);
  // Bun also resolves peer ranges against the registry. Pin them to the
  // archives under test, including peers that have no published version.
  const overrides: Record<string, string> = {
    ...consumerPackage.dependencies,
  };
  if (name === "stele-orm")
    overrides["stele-database"] = "file:../stele-database.tgz";
  if (["stele-websocket", "stele-tcp", "stele-udp", "stele-grpc"].includes(name))
    overrides["stele-transport"] = "file:../stele-transport.tgz";
  if (name === "stele-websocket")
    overrides["stele-sse"] = "file:../stele-sse.tgz";
  const dependencies = { ...overrides, [name]: "file:../" + name + ".tgz" };
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({
      ...consumerPackage,
      dependencies,
      overrides: { ...consumerPackage.overrides, ...overrides },
    }),
  );
  await writeFile(join(dir, "tsconfig.json"), JSON.stringify(consumerTsconfig));
  await writeFile(
    join(dir, "consumer.ts"),
    await readFile(join(root, "tests/consumer.ts.txt")),
  );
  if (name === "stele-cqrs") {
    const readme = run("tar", ["-xOf", archive, "package/README.md"], root, true);
    await writeFile(
      join(dir, "counter.ts"),
      readLiteralSnippet(readme, "Run a local counter"),
    );
  }
  if (name === "stele-transport") {
    const readme = run("tar", ["-xOf", archive, "package/README.md"], root, true);
    await writeFile(
      join(dir, "reservation.ts"),
      readLiteralSnippet(readme, "Reserve a seat in memory"),
    );
    await writeFile(
      join(dir, "stream.ts"),
      readLiteralSnippet(readme, "Test a stream"),
    );
  }
  if (name === "stele-sse") {
    const readme = run("tar", ["-xOf", archive, "package/README.md"], root, true);
    for (const [file, heading] of [
      ["encode.ts", "Encode an event"],
      ["response.ts", "Stream an HTTP response"],
      ["subscription.ts", "Resume a snapshot"],
    ] as const)
      await writeFile(join(dir, file), readLiteralSnippet(readme, heading));
  }
  if (name === "stele-sse" || name === "stele-websocket") {
    if (name === "stele-websocket")
      await writeFile(
        join(dir, "browser.ts"),
        'export * from "stele-websocket/client";\nexport * from "stele-websocket/examples/contract";\n',
      );
    await writeFile(
      join(dir, "tsconfig.browser.json"),
      JSON.stringify({
        ...consumerTsconfig,
        compilerOptions: {
          ...consumerTsconfig.compilerOptions,
          types: [],
          skipLibCheck: false,
          lib: ["ESNext", "DOM", "DOM.Iterable"],
        },
        include: [name === "stele-sse" ? "subscription.ts" : "browser.ts"],
      }),
    );
  }
  if (name === "stele-orm") {
    await writeFile(
      join(dir, "stele-orm.config.ts"),
      await readFile(join(root, "tests/config.ts.txt")),
    );
  }
  run("bun", ["install", "--ignore-scripts"], dir);
  run("bun", ["run", "typecheck"], dir);
  if (name === "stele-sse" || name === "stele-websocket")
    run("bun", ["run", "typecheck", "-p", "tsconfig.browser.json"], dir);
  run("bun", ["run", "consumer.ts"], dir);
  if (name === "stele-cqrs") run("bun", ["run", "counter.ts"], dir);
  if (name === "stele-transport") {
    run("bun", ["run", "reservation.ts"], dir);
    run("bun", ["run", "stream.ts"], dir);
  }
  if (name === "stele-orm") {
    const bin = join(dir, "node_modules", ".bin", "stele-orm");
    const env = { ...process.env, DATABASE_URL: "sqlite://./smoke.sqlite" };
    run(bin, ["migration:generate", "init"], dir, false, env);
    run(bin, ["migration:up"], dir, false, env);
    const status = run(bin, ["migration:status"], dir, true, env);
    if (!/applied.*000001_init/.test(status))
      throw new Error("Installed stele-orm CLI did not record its migration");
    run(bin, ["migration:down", "--yes"], dir, false, env);
  }
  const stage = process.env.STELE_CANDIDATE_DIR;
  // Experimental archives are only for their isolated consumers.
  if (experimental.has(name)) {
    if (manifest.private !== true)
      throw new Error(name + " must remain private");
    return;
  }
  if (stage)
    await writeFile(
      join(stage, name + "-" + manifest.version + ".tgz"),
      await readFile(archive),
      { flag: "wx" },
    );
}

// Exercise the exact package graph, including transitives, outside the
// workspace. Local overrides must never mask an invalid published version.
async function verifyTooling(tempRoot: string, core: string) {
  const stage = process.env.STELE_CANDIDATE_DIR;
  const archives = packTooling(tempRoot);
  let dependency: { name: string; version: string } | undefined;
  for (const item of [...tooling, { name: "stele-core", version: "" }]) {
    const isCore = item.name === "stele-core";
    const path = isCore ? core : archives[item.name]!.slice(5);
    const json = run("tar", ["-xOf", path, "package/package.json"], packageRoot, true);
    const manifest = JSON.parse(json);
    if (manifest.name !== item.name || (!isCore && manifest.version !== item.version))
      throw new Error("Incorrect tooling package " + item.name);
    if (dependency && manifest.dependencies?.[dependency.name] !== dependency.version)
      throw new Error(item.name + " must pin " + dependency.name + " at pack time");
    const files = run("tar", ["-tzf", path], packageRoot, true).split("\n");
    verifyArchive(files, parseManifest(json));
    if (isCore && files.some((path) => /^package\/cli\/(?!config\.ts$|scheduler\.ts$)/.test(path)))
      throw new Error("Core must only ship CLI compatibility adapters");
    if (item.name === "@progchris/stele-cli" && (!files.includes("package/bin/stele.ts") ||
      !files.some((file) => file.endsWith(".tpl"))))
      throw new Error("Missing CLI executable or resource templates");
    if (!isCore && stage)
      await writeFile(join(stage, basename(path)),
        await readFile(path), { flag: "wx" });
    dependency = item;
  }
}

const tempRoot = await mkdtemp(join(tmpdir(), "stele-package-"));
try {
  const archivePath = join(tempRoot, "stele-core.tgz");
  const consumerRoot = join(tempRoot, "consumer");
  await mkdir(consumerRoot);

  run(
    "bun",
    ["pm", "pack", "--destination", tempRoot, "--ignore-scripts", "--quiet"],
    packageRoot,
  );
  const generatedArchive = (await readdir(tempRoot)).find((file) =>
    file.endsWith(".tgz"),
  );
  if (!generatedArchive) {
    throw new Error("bun pm pack did not produce a tarball");
  }
  await rename(join(tempRoot, generatedArchive), archivePath);
  await verifyTooling(tempRoot, archivePath);

  const archiveFiles = run("tar", ["-tzf", archivePath], packageRoot, true)
    .split("\n")
    .filter(Boolean);
  const manifest = parseManifest(
    await readFile(join(packageRoot, "package.json"), "utf8"),
  );
  verifyArchive(archiveFiles, manifest);
  if (!archiveFiles.includes("package/bin/stele.ts"))
    throw new Error("Missing stele executable in the Core archive");

  // Read the README shipped in the archive, not an independently maintained example.
  const archivedReadme = run(
    "tar",
    ["-xOf", archivePath, "package/README.md"],
    packageRoot,
    true,
  );
  const docConsumers = createDocSnippetConsumers(archivedReadme);
  docConsumers["load.ts"] = await readFile(
    join(import.meta.dir, "load-consumer.ts.txt"),
    "utf8",
  );
  // Additional examples are checked by TypeScript only. Only reviewed fixtures run.
  docConsumers["doc-start.ts"] = readLiteralSnippet(
    archivedReadme,
    "First application",
  );
  docConsumers["doc-providers.ts"] = readLiteralSnippet(
    archivedReadme,
    "Application providers",
  );
  docConsumers["doc-cli.ts"] = readLiteralSnippet(
    archivedReadme,
    "Project configuration and templates",
  );
  docConsumers["doc-guards.ts"] = readLiteralSnippet(
    archivedReadme,
    "Middleware and guards",
  );
  await Promise.all([
    ...Object.entries(docConsumers).map(([name, source]) =>
      writeFile(join(consumerRoot, name), source),
    ),
    writeFile(join(consumerRoot, "http.ts"), httpSource),
    writeFile(join(consumerRoot, "injection.ts"), injectionSource),
    writeFile(join(consumerRoot, "validation.ts"), validationSource),
    writeFile(
      join(consumerRoot, "package.json"),
      `${JSON.stringify(consumerPackage, null, 2)}\n`,
    ),
    writeFile(
      join(consumerRoot, "tsconfig.json"),
      `${JSON.stringify(consumerTsconfig, null, 2)}\n`,
    ),
    writeFile(join(consumerRoot, "smoke.ts"), consumerSource),
    writeFile(join(consumerRoot, "readiness.ts"), readinessSource),
    writeFile(join(consumerRoot, "logs.ts"), logSource),
  ]);

  run("bun", ["install"], consumerRoot);
  run("bun", ["install", "--frozen-lockfile"], consumerRoot);
  const binary = join(consumerRoot, "node_modules/.bin/stele");
  if (!run(binary, ["--help"], consumerRoot, true).includes("controller"))
    throw new Error("Missing installed stele command");
  if (
    run(binary, ["--version"], consumerRoot, true).trim() !==
    (await Bun.file(join(packageRoot, "package.json")).json()).version
  )
    throw new Error("Incorrect stele version");
  run("bun", ["run", "typecheck"], consumerRoot);
  run("bun", ["run", "smoke.ts"], consumerRoot);
  run("bun", ["run", "readiness.ts"], consumerRoot);
  run("bun", ["run", "logs.ts"], consumerRoot);
  run("bun", ["run", "http.ts"], consumerRoot);
  run("bun", ["run", "validation.ts"], consumerRoot);
  run("bun", ["run", "doc-http-runtime.ts"], consumerRoot);
  run("bun", ["run", "doc-testing.ts"], consumerRoot);

  // OpenAPI structural validation: generate a document from a synthetic fixture,
  // assert the top-level structure has openapi, info, paths keys, and that no
  // operation contains a $ref (the inputOf() check already throws at runtime,
  // but we verify the shape of a well-formed document here as well).
  const openApiFixtureSource = `
import { Application, RouteGroup, Router, Controller, Guard } from "stele-core";
class Items extends Controller { list() { return []; } }
class BearerAuth extends Guard { allows() { return true; } }
class Routes extends RouteGroup {
  register(r) {
    r.get("/items", Items, "list", { guards: [BearerAuth] });
  }
}
class App extends Application { override readonly groups = [Routes]; }
const catalog = await new App({ health: false }).inspect();
const doc = catalog.openApi({ title: "Smoke", version: "1" }, {
  securitySchemes: { BearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" } },
});
// Assert top-level structure
if (!("openapi" in doc)) throw new Error("OpenAPI doc missing 'openapi' key");
if (!("info" in doc)) throw new Error("OpenAPI doc missing 'info' key");
if (!("paths" in doc)) throw new Error("OpenAPI doc missing 'paths' key");
// Assert components.securitySchemes is present when option provided
if (!doc.components?.securitySchemes?.BearerAuth) throw new Error("Missing components.securitySchemes.BearerAuth");
// Assert the guarded operation has a security array
const op = doc.paths["/items"]?.get;
if (!op) throw new Error("Missing /items GET operation");
if (!Array.isArray(op.security) || op.security.length === 0) throw new Error("Missing security array on guarded operation");
// Assert no $ref in the document (inline schemas only)
const docJson = JSON.stringify(doc);
if (docJson.includes('"$ref"') || docJson.includes('"$dynamicRef"')) throw new Error("OpenAPI doc must not contain \\$ref");
console.log("OpenAPI structural validation passed");
`;
  await writeFile(join(consumerRoot, "openapi-structural.ts"), openApiFixtureSource);
  run("bun", ["run", "openapi-structural.ts"], consumerRoot);
  await verifyExtensionPackage(tempRoot, "stele-database");
  await verifyExtensionPackage(tempRoot, "stele-orm");
  await verifyExtensionPackage(tempRoot, "stele-mongodb");
  await verifyExtensionPackage(tempRoot, "stele-auth");
  await verifyExtensionPackage(tempRoot, "stele-upload");
  await verifyExtensionPackage(tempRoot, "stele-redis");
  await verifyExtensionPackage(tempRoot, "stele-transport");
  await verifyExtensionPackage(tempRoot, "stele-sse");
  await verifyExtensionPackage(tempRoot, "stele-websocket");
  await verifyExtensionPackage(tempRoot, "stele-events");
  await verifyExtensionPackage(tempRoot, "stele-tcp");
  await verifyExtensionPackage(tempRoot, "stele-udp");
  await verifyExtensionPackage(tempRoot, "stele-grpc");
  await verifyExtensionPackage(tempRoot, "stele-cqrs");
  for (const name of ["stele-grpc", "stele-cqrs"]) {
    const quarantine = join(tempRoot, "quarantine-" + name);
    await mkdir(quarantine);
    await rename(join(tempRoot, name + ".tgz"), join(quarantine, "renamed.tgz"));
    await rejects(checkCandidates(quarantine), /Private package in release candidates: renamed\.tgz/);
    console.log("Rejected renamed private archive", name);
  }
  const stage = process.env.STELE_CANDIDATE_DIR;
  if (stage) {
    const load = run("bun", ["run", "load.ts"], consumerRoot, true);
    const parsed = JSON.parse(load);
    console.log("Packed workload passed", parsed.series);
    await writeFile(
      join(stage, "load.json"),
      JSON.stringify(parsed, null, 2) + "\n",
      { flag: "wx" },
    );
    await writeFile(
      join(stage, generatedArchive),
      await readFile(archivePath),
      { flag: "wx" },
    );
    await checkCandidates(stage);
  }
  if (evidencePath) {
    const logQualification: unknown = JSON.parse(
      await readFile(join(consumerRoot, "log-results.json"), "utf8"),
    );
    const qualification: unknown = JSON.parse(
      await readFile(join(consumerRoot, "readiness-results.json"), "utf8"),
    );
    await writeFile(
      evidencePath,
      `${JSON.stringify(
        {
          schemaVersion: 1,
          passed: true,
          timestamp: new Date().toISOString(),
          runtime: {
            bun: Bun.version,
            platform: process.platform,
            arch: process.arch,
          },
          hashes: {
            archiveSha256: sha256(await readFile(archivePath)),
            readinessConsumerSha256: sha256(readinessSource),
            logConsumerSha256: sha256(logSource),
            smokeConsumerSha256: sha256(consumerSource),
            httpConsumerSha256: sha256(httpSource),
            injectionConsumerSha256: sha256(injectionSource),
            validationConsumerSha256: sha256(validationSource),
            httpReadmeSnippetSha256: sha256(
              docConsumers["doc-http-compile.ts"]!,
            ),
            testingReadmeConsumerSha256: sha256(
              docConsumers["doc-testing.ts"]!,
            ),
            consumerLockSha256: sha256(
              await readFile(join(consumerRoot, "bun.lock")),
            ),
          },
          validation: [
            "archive contents",
            "isolated archive install",
            "frozen lockfile install",
            "consumer tsc --noEmit",
            "class-only application, typed actions and negative contracts",
            "real Bun HTTP readiness",
            "real Bun HTTP packed logs",
            "packed HTTP-01 middleware boundary",
            "packed VAL01 route validation",
            "literal HTTP-01 and TEST-02 README compile and runtime",
          ],
          qualification,
          logQualification,
        },
        null,
        2,
      )}\n`,
      { flag: "wx" },
    );
    console.log(`Package qualification evidence: ${evidencePath}`);
  }
} finally {
  await rm(tempRoot, { recursive: true, force: true });
}
