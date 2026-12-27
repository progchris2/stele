import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parseHTML } from "linkedom";
import { ExampleChecks } from "./check-examples.ts";

const playground = JSON.parse(readFileSync("../playground/package.json", "utf8"));
const core = playground.dependencies["stele-core"];
const cli = JSON.parse(readFileSync("node_modules/create-stele/package.json", "utf8")).version;
const local = process.argv.includes("--local");
const dir = local ? "dist-local" : "dist";
const origin = local ? "http://127.0.0.1:4545" : "https://progchris2.github.io";
const base = local ? "/" : "/stele/";
const paths = readdirSync(dir, { recursive: true, encoding: "utf8" });
const built = new Set(paths);
const pages = new Map<string, Document>();
const read = (path: string) => readFileSync(join(dir, path), "utf8");

if (!local) {
  assert.ok(!paths.some(path => /playground/i.test(path)), "Local playground leaked into public build");
  const spec = JSON.parse(read("api/openapi.json"));
  assert.equal(spec.info.version, core);
  assert.deepEqual(Object.keys(spec.paths).sort(), ["/api/hello/{name}", "/api/messages", "/api/users/{id}"]);
  const sitemap = read("sitemap-0.xml");
  assert.ok(sitemap.includes(origin + base + "fr/examples/"));
  assert.ok(!sitemap.includes("playground"));
}

for (const path of paths.filter(p => p.endsWith("index.html"))) {
  const relative = path.slice(0, -"index.html".length);
  const url = base + relative;
  const html = read(path);
  assert.ok(!html.includes("node_modules/"), "Build path exposed in " + url);
  const { document } = parseHTML(html);
  const first = (selector: string) => document.querySelector(selector);
  const text = (selector: string) =>
    Array.from(document.querySelectorAll(selector), el => el.textContent).join("");
  const fr = relative.startsWith("fr/");
  assert.equal(first("html")?.getAttribute("lang"), fr ? "fr" : "en", url);
  assert.equal(document.querySelectorAll("h1").length, 1, url);
  assert.ok(first("meta[name=description]")?.getAttribute("content"), url);
  assert.ok(text("main").trim().length > 180, "Empty article " + url);
  assert.equal(document.querySelector("starlight-lang-select")?.querySelectorAll("option").length, 2, url);
  assert.equal(first(".brand img")?.getAttribute("src"), base + "stele.webp", url);
  if (!local) {
    assert.equal(first('link[rel="canonical"]')?.getAttribute("href"), origin + url, url);
    assert.equal(document.querySelectorAll("stele-playground, a[href$='/playground/']").length, 0, url);
  }
  if (fr) assert.ok(first("[data-translations]")?.getAttribute("data-translations")?.includes("Effacer"), url);
  if (relative.endsWith("examples/")) {
    assert.equal(ExampleChecks.read(document, "registration", "source", "data-test-id"),
      readFileSync("../playground/src/registration.test.ts", "utf8").trim(), url);
  }
  if (relative === "" || relative === "fr/") {
    const source = readFileSync("../playground/src/registration.test.ts", "utf8");
    for (const id of ["Routes", "Signup", "Accounts", "RegistrationOpen", "Receipt", "Users", "test"]) {
      const excerpt = ExampleChecks.read(document, id, "source");
      assert.ok(excerpt.length > 50 && source.includes(excerpt), "Invalid registration excerpt " + id);
    }
    assert.equal(text(".version span"), "Core v" + core, url);
    assert.equal(text("stele-install code"), "bunx create-stele@" + cli + " demo --template module --package-manager bun --install", url);
    assert.equal(first("[data-stele-view] a")?.getAttribute("href"), url + "view/", url);
    assert.ok(text("[data-stele-view] h2").includes(playground.devDependencies["stele-view"]), url);
  }
  if (url.endsWith("/api/")) {
    assert.equal(document.querySelectorAll("[data-symbol]").length, 53, url);
    for (const id of ["Inject", "Token", "bind", "factory", "value", "HttpTransportOptions", "SecuritySchemeObject"]) {
      assert.equal(document.querySelectorAll("#" + id).length, 1, url + " missing " + id);
    }
    assert.equal(document.querySelectorAll('[data-symbol] a[href*="/blob/core-v' + core + '/packages/core/"]').length, 53, url);
    assert.ok(text("#Application").includes("listen("));
    assert.ok(text("#RouteCatalog").includes("openApi("));
    assert.ok(text("#StandardSchemaV1").includes("StandardSchemaV1"));
  }
  if (relative.endsWith("examples/")) assert.equal(document.querySelectorAll("[data-example-id]").length, 3, url);
  if (relative.endsWith("view/")) {
    for (const [id, file] of Object.entries({
      notes: "twig/index.twig", counter: "twig/app.ts", agenda: "inertia/Page.ts",
    })) {
      const expected = readFileSync(join("node_modules/create-stele/templates", file), "utf8")
        .replaceAll("__ENTRY__", "client/app.ts").trim();
      assert.equal(ExampleChecks.read(document, id, "source"), expected, url + " " + file);
    }
  }
  pages.set(url, document);
}

for (const [url, document] of pages) {
  const relative = url.slice(base.length);
  const counterpart = base + (relative.startsWith("fr/") ? relative.slice(3) : "fr/" + relative);
  assert.ok(pages.has(counterpart), "Missing translation for " + url);
  assert.equal(document.querySelector("starlight-lang-select")?.querySelectorAll("option[value='" + counterpart + "']").length, 1, url);
  const refs = document.querySelectorAll("a[href], img[src], script[src], link[href]");
  for (const element of refs) {
    const href = element.getAttribute("href") ?? element.getAttribute("src");
    assert.ok(href !== null, url);
    const link = new URL(href, origin + url);
    if (link.origin !== origin || (local && link.pathname === "/api/openapi.json")) continue;
    assert.ok(link.pathname.startsWith(base), url + " → " + href);
    const dest = pages.get(link.pathname);
    if (dest) {
      if (element.localName === "a") {
        assert.equal(link.pathname.startsWith(base + "fr/"), url.startsWith(base + "fr/"), url + " → " + href);
      }
      if (link.hash) {
        const id = decodeURIComponent(link.hash.slice(1));
        assert.ok(dest.getElementById(id), url + " → " + href);
      }
    } else assert.ok(built.has(link.pathname.slice(base.length)), url + " → " + href);
  }
}
assert.equal(pages.has(base + "playground/"), local);
for (const lang of ["en", "fr"]) assert.ok(paths.some(p => p.startsWith("pagefind/pagefind." + lang + "_")));
if (!local) {
  const en = pages.get(base + "examples/");
  const fr = pages.get(base + "fr/examples/");
  assert.ok(en && fr, "Missing bilingual examples");
  ExampleChecks.verify(en, fr);
}
console.log(pages.size + " pages checked under " + base + " including links, assets, search and API exports.");
