import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { load } from "cheerio";

const paths = readdirSync("dist", { recursive: true });
const built = new Set(paths);
const pages = new Map();
for (const path of paths.filter((p) => p.endsWith("index.html"))) {
  const url = "/" + path.slice(0, -"index.html".length);
  const html = readFileSync("dist/" + path, "utf8");
  const $ = load(html);
  const fr = url.startsWith("/fr/");
  assert.equal($("html").attr("lang"), fr ? "fr" : "en", url);
  assert.equal($("h1").length, 1, url);
  assert.ok($("meta[name=description]").attr("content"), url);
  assert.ok($("main").text().trim().length > 180, "Empty article " + url);
  assert.equal($("starlight-lang-select").first().find("option").length, 2, url);
  if (fr) assert.ok($("[data-translations]").attr("data-translations").includes("Effacer"), url);
  if (url.endsWith("/api/")) {
    assert.equal($("[data-symbol]").length, 37);
    assert.ok($("#Application").text().includes("listen("));
    assert.ok($("#RouteCatalog").text().includes("openApi("));
  }
  pages.set(url, $);
}

for (const [url, $] of pages) {
  const counterpart = url.startsWith("/fr/") ? url.slice(3) : "/fr" + url;
  assert.ok(pages.has(counterpart), "Missing translation for " + url);
  assert.equal($("starlight-lang-select").first().find("option[value='" + counterpart + "']").length, 1, url);
  const refs = $("a[href], img[src], script[src], link[rel=stylesheet]").toArray();
  for (const element of refs) {
    const href = $(element).attr("href") ?? $(element).attr("src");
    const link = new URL(href, "https://local" + url);
    if (link.origin !== "https://local" || link.pathname === "/api/openapi.json") continue;
    const dest = pages.get(link.pathname);
    if (dest) {
      assert.equal(link.pathname.startsWith("/fr/"), url.startsWith("/fr/"), url + " → " + href);
      if (link.hash) {
        const id = decodeURIComponent(link.hash.slice(1));
        assert.ok(dest("[id]").toArray().some((el) => dest(el).attr("id") === id), url + " → " + href);
      }
    } else assert.ok(built.has(link.pathname.slice(1)), url + " → " + href);
  }
}
for (const lang of ["en", "fr"]) assert.ok(paths.some((p) => p.startsWith("pagefind/pagefind." + lang + "_")));
console.log(pages.size + " localized pages checked, including links, anchors, assets, search and API exports.");
