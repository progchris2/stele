import {
  Application,
  ConfigService,
  Controller,
  Probe,
  RouteGroup,
  type Router,
  Service,
} from "@stele/core";
import { lifecycle } from "./lifecycle";
const env = process.env;
function port(value: string | undefined) {
  if (!value || !/^[1-9]\d*$/.test(value)) throw new Error("Invalid port");
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number > 65535)
    throw new Error("Invalid port");
  return number;
}
const businessPort = port(env.PORT);
const managementPort = port(env.MANAGEMENT_PORT);
if (
  businessPort === managementPort ||
  (env.HOST !== "0.0.0.0" && env.HOST !== "127.0.0.1") ||
  env.NODE_ENV !== "production" ||
  !["A", "B"].includes(env.RELEASE ?? "") ||
  !["good", "bad"].includes(env.DEPENDENCY ?? "") ||
  !["0", "1"].includes(env.OPS_FIXTURE ?? "")
)
  throw new Error("Invalid deployment configuration");
const release = env.RELEASE!;
const fixture = env.OPS_FIXTURE === "1";
let alive = false;
let entered = false;
let completed = false;
let releaseSlow: (() => void) | undefined;
const events: string[] = [];
function event(name: string) {
  events.push(name);
  console.log(JSON.stringify({ event: name, release }));
}

class LocalResource extends Service {
  override async start() {
    alive = true;
    event("resource-started");
  }
  override async stop() {
    alive = false;
    event("resource-stopped");
  }
}

class Dependency extends Probe {
  check() {
    return env.DEPENDENCY === "good" && alive;
  }
}

class BusinessController extends Controller {
  hello() {
    return { release };
  }

  async slow() {
    if (entered) return new Response(null, { status: 409 });
    entered = true;
    event("slow-entered");
    await new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    if (!alive) throw new Error("resource released before request settlement");
    completed = true;
    event("slow-handler-settled");
    return { release, resourceAlive: alive };
  }
}

class BusinessRoutes extends RouteGroup {
  register(router: Router) {
    router.get("/hello", BusinessController, "hello");
    if (fixture) router.get("/fixture/slow", BusinessController, "slow");
  }
}

// Unauthenticated controls are strictly for the local qualification.
class FixtureController extends Controller {
  state() {
    return {
      release,
      ready: owner.isReady(),
      resourceAlive: alive,
      entered,
      completed,
      pending: server.hasPendingWork(),
      events,
    };
  }

  resume() {
    if (!entered || !releaseSlow) return new Response(null, { status: 409 });
    releaseSlow();
    return { released: true, release };
  }
}

class FixtureRoutes extends RouteGroup {
  override readonly prefix = "/fixture";
  register(router: Router) {
    router.get("/state", FixtureController, "state");
    router.post("/release", FixtureController, "resume");
  }
}

abstract class Deployment extends Application {
  override readonly probes = [Dependency];
  protected override acceptsTraffic(): boolean {
    return owner.isReady();
  }
}

class Business extends Deployment {
  override readonly services = [LocalResource];
  override readonly groups = [BusinessRoutes];
}

class Management extends Deployment {
  override readonly groups = fixture ? [FixtureRoutes] : [];
}

const config = new ConfigService({
  HOST: env.HOST,
  METRICS_PORT: "0",
  NODE_ENV: env.NODE_ENV,
});
const server = new Business({
  config,
  probeCacheMs: 0,
  shutdownTimeoutMs: 5000,
});
const management = new Management({ config, probeCacheMs: 0 });
const owner = lifecycle({
  stopBusiness: () => server.stop(),
  hasPendingWork: () => server.hasPendingWork(),
  stopManagement: async () => {
    event("management-stopping");
    await management.stop();
    event("management-stopped");
  },
});

process.on("SIGTERM", () => {
  const stopped = owner.stop();
  event("withdrawn");
  void stopped.then(
    () => process.exit(0),
    (error) => {
      console.error(String(error));
      process.exit(1);
    },
  );
});
try {
  await management.listen(managementPort);
  await server.listen(businessPort);
  owner.started();
  console.log(
    JSON.stringify({
      event: "started",
      release,
      bun: Bun.version,
      platform: process.platform,
      arch: process.arch,
      businessPort,
      managementPort,
    }),
  );
} catch (error) {
  await owner
    .stop()
    .catch((shutdownError) => console.error(String(shutdownError)));
  throw error;
}
