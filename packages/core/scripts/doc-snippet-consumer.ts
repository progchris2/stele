// Runtime qualification is deliberately restricted to these reviewed examples.
// Compilation still uses the literal README fence, not a reconstructed example.
export const httpSnippetFixture = `import { HttpException } from "stele-core";

throw new HttpException({
  status: 404,
  type: "https://example.com/problems/account-not-found",
  title: "Account not found",
  detail: "No account exists for this identifier.",
  code: "ACCOUNT_NOT_FOUND",
});`;

export const testSnippetFixture = `import { Application, Controller, type HttpContext, RouteGroup, type Router } from "stele-core";

class HelloController extends Controller {
  greet(ctx: HttpContext<"/:name">) {
    return { message: "Hello, " + ctx.params.name + "!" };
  }
}

class HelloRoutes extends RouteGroup {
  override readonly prefix = "/hello";

  register(router: Router): void {
    router.get("/:name", HelloController, "greet");
  }
}

class App extends Application {
  override readonly groups = [HelloRoutes];
}

const app = new App();
await app.start();
try {
  const response = await app.fetch(new Request("http://local/hello/Stele"));
  const body = await response.json() as { message: string };
  if (body.message !== "Hello, Stele!") throw new Error("Unexpected response");
} finally {
  await app.stop();
}`;

export function readLiteralSnippet(readme: string, heading: string): string {
  const sections = readme.split(`### ${heading}\n`);
  if (sections.length !== 2) throw new Error(`Expected exactly one README section: ${heading}`);
  const section = sections[1]!.split(/\n#{1,3} /)[0]!;
  const fences = [...section.matchAll(/^```ts\r?\n([\s\S]*?)^```\s*$/gm)];
  if (fences.length !== 1) throw new Error(`Expected exactly one TypeScript fence: ${heading}`);
  return fences[0]![1]!.trim();
}

export function createDocSnippetConsumers(readme: string): Record<string, string> {
  const http = readLiteralSnippet(readme, "HTTP errors");
  const testing = readLiteralSnippet(readme, "In-memory tests");
  // Reject drift before executing code from documentation. Changing a reviewed
  // example requires reviewing its runtime fixture here as well.
  if (http !== httpSnippetFixture) throw new Error("HTTP-01 README snippet differs from reviewed public HttpException fixture (HttpError is not exported)");
  if (testing !== testSnippetFixture) throw new Error("TEST-02 README snippet differs from reviewed Application fixture");
  const importEnd = http.indexOf("\n");
  return {
    "doc-http-compile.ts": http,
    "doc-http-runtime.ts": `${http.slice(0, importEnd)}
import { Application, Controller, type Router, RouteGroup } from "stele-core";
class Accounts extends Controller {
  show() {
${http.slice(importEnd + 1)}
  }
}
class Routes extends RouteGroup { register(r: Router) { r.get("/accounts/:id", Accounts, "show"); } }
class App extends Application { override readonly groups = [Routes]; }
const app = new App();
await app.start();
try {
  const response = await app.fetch(new Request("http://test/accounts/42", { headers: { "x-request-id": "doc-id" } }));
  const problem = await response.json() as { status?: number; code?: string; requestId?: string };
  if (response.status !== 404 || problem.status !== 404 || problem.code !== "ACCOUNT_NOT_FOUND" || problem.requestId !== "doc-id" || response.headers.get("content-type") !== "application/problem+json") throw new Error("HTTP-01 literal README runtime failed");
} finally { await app.stop(); }
`,
    "doc-testing.ts": testing,
  };
}
