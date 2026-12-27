// Local diagnostic only. Compare the same action and payload in memory.
import {
  Application,
  Controller,
  HttpContext,
  InMemoryLoggerAdapter,
  RouteGroup,
  Token,
  factory,
  type Router,
} from "../index";

const data = new Token<object>("data");

class Show extends Controller {
  static readonly inject = [data, data] as const;
  constructor(
    readonly left: object,
    readonly right: object,
  ) {
    super();
  }
  show() {
    return { same: this.left === this.right };
  }
}
class Routes extends RouteGroup {
  register(router: Router) {
    router.get("/", Show, "show");
  }
}

async function measure(scope: "singleton" | "request" | "transient") {
  let created = 0;
  const create = () => {
    created++;
    return {};
  };
  // HttpContext makes the consumer request-scoped so both transient sites
  // are exercised on every request rather than just at application startup.
  const provider =
    scope === "transient"
      ? factory(data, create, [HttpContext]).transient()
      : factory(data, create)[scope]();
  class App extends Application {
    override readonly groups = [Routes];
    override readonly providers = [provider];
  }
  const app = new App({ logger: new InMemoryLoggerAdapter("error") });
  const input = new Request("http://local/");
  const batch = async (count: number) => {
    const start = performance.now();
    for (let i = 0; i < count; i++) {
      const response = await app.fetch(input);
      if (
        response.status !== 200 ||
        ((await response.json()) as { same: boolean }).same !==
          (scope !== "transient")
      )
        throw new Error("Unexpected dependency identity");
    }
    return ((performance.now() - start) * 1000) / count;
  };
  await app.start();
  try {
    await batch(500);
    const samples = [];
    for (let i = 0; i < 7; i++) samples.push(await batch(1000));
    const expected =
      scope === "singleton" ? 1 : scope === "request" ? 7500 : 15000;
    if (created !== expected)
      throw new Error("Unexpected creation count " + created);
    return {
      scope,
      created,
      medianUs: samples.sort((a, b) => a - b)[3]!.toFixed(2),
    };
  } finally {
    await app.stop();
  }
}

const results = [];
for (const scope of ["singleton", "request", "transient"] as const)
  results.push(await measure(scope));
console.table(results);
