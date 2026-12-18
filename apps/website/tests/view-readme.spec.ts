import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

test("the published View package runs the three README examples", async ({ page }) => {
  const readme = readFileSync("../../packages/stele-view/README.md", "utf8");
  const blocks = Array.from(readme.matchAll(/^```ts\n([\s\S]*?)^```/gm), match => match[1]!);
  expect(blocks).toHaveLength(3);
  const hello = readme.match(/^```twig\n([\s\S]*?)^```/m)?.[1];
  const layout = readme.match(/`(<main>.*?<\/main>)`/)?.[1];
  if (!hello || !layout) throw new Error("Missing README templates");

  // Resolve Core and View from the playground's frozen installation.
  const root = resolve("../playground");
  const cwd = mkdtempSync(join(root, ".examples-"));
  const write = (file: string, text: string) => writeFileSync(join(cwd, file), text);
  try {
    for (const dir of ["views", "dist/.vite", "dist/assets"]) {
      mkdirSync(join(cwd, dir), { recursive: true });
    }
    write("views/hello.twig", hello);
    write("views/layout.twig", layout);
    write("dist/.vite/manifest.json", JSON.stringify({ "client/app.ts": { file: "assets/app.js" } }));
    write("dist/assets/app.js", "");
    write("welcome.ts", blocks[0]!);
    write("schedule.ts", blocks[1]!);
    write("greeting.ts", blocks[2]!);
    write("tsconfig.json", JSON.stringify({
      extends: "../tsconfig.json", compilerOptions: { lib: ["ESNext", "DOM", "DOM.Iterable"] }, include: ["*.ts"],
    }));
    write("app.ts", `
import { Application, RouteGroup, type Router } from "stele-core";
import { Welcome } from "./welcome";
import { Schedule } from "./schedule";

class Pages extends RouteGroup {
  register(router: Router) {
    router.get("/welcome", Welcome, "index");
    router.get("/agenda", Schedule, "index");
  }
}
class Site extends Application {
  override readonly groups = [Pages];
}

const app = new Site();
await app.start();
try {
  const welcome = await app.fetch(new Request("http://local/welcome"));
  const agenda = await app.fetch(new Request("http://local/agenda"));
  if (!welcome.ok || !agenda.ok) throw new Error("View route failed");
  const html = await agenda.text();
  if (!html.includes('"component":"Agenda"') || !html.includes("Bookbinding")) throw new Error(html);
  if (!(await welcome.text()).includes("<main><h1>Hello Ada</h1></main>")) throw new Error("Twig output mismatch");
} finally {
  await app.stop();
}
`);
    execFileSync(join(root, "node_modules/.bin/tsc"), ["--noEmit"], { cwd, stdio: "inherit" });
    execFileSync("bun", ["app.ts"], { cwd, timeout: 10_000 });
    const script = execFileSync("bun", ["build", "greeting.ts", "--target=browser", "--format=iife"],
      { cwd, encoding: "utf8" });
    await page.setContent('<stele-greeting name="Ada"></stele-greeting>');
    await page.addScriptTag({ content: script });
    const greeting = page.locator("stele-greeting");
    await expect(greeting).toHaveText("Hello Ada");
    await greeting.evaluate(element => element.removeAttribute("name"));
    await expect(greeting).toHaveText("Hello world");
  } finally {
    rmSync(cwd, { force: true, recursive: true });
  }
});
