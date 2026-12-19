import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { load } from "cheerio";
import { ExampleChecks } from "./check-examples.mjs";

const playground = JSON.parse(readFileSync("../playground/package.json", "utf8"));
const core = playground.dependencies["stele-core"];
const cli = JSON.parse(readFileSync("node_modules/create-stele/package.json", "utf8")).version;
const local = process.argv.includes("--local");
const dir = local ? "dist-local" : "dist";
const origin = local ? "http://127.0.0.1:4545" : "https://progchris2.github.io";
const base = local ? "/" : "/stele/";
const paths = readdirSync(dir, { recursive: true });
const built = new Set(paths);
const pages = new Map();
const read = path => readFileSync(join(dir, path), "utf8");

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
  const $ = load(html);
  const fr = relative.startsWith("fr/");
  assert.equal($("html").attr("lang"), fr ? "fr" : "en", url);
  assert.equal($("h1").length, 1, url);
  assert.ok($("meta[name=description]").attr("content"), url);
  assert.ok($("main").text().trim().length > 180, "Empty article " + url);
  assert.equal($("starlight-lang-select").first().find("option").length, 2, url);
  assert.equal($(".brand img").attr("src"), base + "stele.webp", url);
  if (!local) {
    assert.equal($('link[rel="canonical"]').attr("href"), origin + url, url);
    assert.equal($("stele-playground, a[href$='/playground/']").length, 0, url);
  }
  if (fr) assert.ok($("[data-translations]").attr("data-translations").includes("Effacer"), url);
  if (relative.endsWith("examples/")) {
    assert.equal(ExampleChecks.read($, "registration", "source", "data-test-id"),
      readFileSync("../playground/src/registration.test.ts", "utf8").trim(), url);
  }
  if (relative === "" || relative === "fr/") {
    const source = readFileSync("../playground/src/registration.test.ts", "utf8");
    for (const id of ["Routes", "Signup", "Accounts", "RegistrationOpen", "Receipt", "Users", "test"]) {
      const excerpt = ExampleChecks.read($, id, "source");
      assert.ok(excerpt.length > 50 && source.includes(excerpt), "Invalid registration excerpt " + id);
    }
    assert.equal($(".version span").text(), "Core v" + core, url);
    assert.equal($("stele-install code").text(), "bunx create-stele@" + cli + " demo --template module --package-manager bun --install", url);
    assert.equal($("[data-stele-view] a").attr("href"), url + "view/", url);
    assert.ok($("[data-stele-view] h2").text().includes(playground.devDependencies["stele-view"]), url);
  }
  if (url.endsWith("/api/")) {
    assert.equal($("[data-symbol]").length, 38);
    assert.ok($("#Inject").length, url);
    assert.ok($('a[href*="/blob/core-v' + core + '/packages/core/"]').length, url);
    assert.ok($("#Application").text().includes("listen("));
    assert.ok($("#RouteCatalog").text().includes("openApi("));
    assert.ok($("#StandardSchemaV1").text().includes("StandardSchemaV1"));
  }
  if (relative.endsWith("examples/")) assert.equal($("[data-example-id]").length, 3, url);
  if (relative.endsWith("view/")) {
    for (const [id, file] of Object.entries({
      notes: "twig/index.twig", counter: "twig/app.ts", agenda: "inertia/Page.ts",
    })) {
      const expected = readFileSync(join("node_modules/create-stele/templates", file), "utf8")
        .replaceAll("__ENTRY__", "client/app.ts").trim();
      assert.equal(ExampleChecks.read($, id, "source"), expected, url + " " + file);
    }
  }
  pages.set(url, $);
}

for (const [url, $] of pages) {
  const relative = url.slice(base.length);
  const counterpart = base + (relative.startsWith("fr/") ? relative.slice(3) : "fr/" + relative);
  assert.ok(pages.has(counterpart), "Missing translation for " + url);
  assert.equal($("starlight-lang-select").first().find("option[value='" + counterpart + "']").length, 1, url);
  const refs = $("a[href], img[src], script[src], link[href]").toArray();
  for (const element of refs) {
    const href = $(element).attr("href") ?? $(element).attr("src");
    const link = new URL(href, origin + url);
    if (link.origin !== origin || (local && link.pathname === "/api/openapi.json")) continue;
    assert.ok(link.pathname.startsWith(base), url + " → " + href);
    const dest = pages.get(link.pathname);
    if (dest) {
      if (element.name === "a") {
        assert.equal(link.pathname.startsWith(base + "fr/"), url.startsWith(base + "fr/"), url + " → " + href);
      }
      if (link.hash) {
        const id = decodeURIComponent(link.hash.slice(1));
        assert.ok(dest("[id]").toArray().some(el => dest(el).attr("id") === id), url + " → " + href);
      }
    } else assert.ok(built.has(link.pathname.slice(base.length)), url + " → " + href);
  }
}
assert.equal(pages.has(base + "playground/"), local);
for (const lang of ["en", "fr"]) assert.ok(paths.some(p => p.startsWith("pagefind/pagefind." + lang + "_")));
if (!local) ExampleChecks.verify(pages.get(base + "examples/"), pages.get(base + "fr/examples/"));
console.log(pages.size + " pages checked under " + base + " including links, assets, search and API exports.");
