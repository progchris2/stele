import { test, expect } from "@playwright/test";

for (const fr of [false, true]) {
  const language = fr ? "fr" : "en";
  const base = fr ? "/fr/" : "/";

  test(language + " — live API and failure cases", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(base + "playground/");
    const run = page.locator("#play-run");
    const result = page.locator("#play-response");
    await page.locator("#play-value:enabled").fill("Zoé");
    await run.click();
    await expect(result).toContainText("Hello, Zoé!");
    for (const [demo, success, failure] of [
      ["hello", "Hello, Zoé!", "INVALID_NAME"],
      ["users", "Grace Hopper", "USER_NOT_FOUND"],
      ["validation", fr ? "Merci" : "Thanks", "VALIDATION_ERROR"],
    ] as const) {
      await page.locator('[data-choice="' + demo + '"]').click();
      await page.locator('[data-preset="1"]').click();
      await run.click();
      await expect(result).toContainText(success);
      await expect(page.locator("#play-status")).toContainText("200");
      await page.locator('[data-preset="2"]').click();
      await run.click();
      await expect(result).toContainText(failure);
      await expect(page.locator("#play-status")).toContainText(demo === "users" ? "404" : "400");
    }
    await page.route("**/api/messages", route => route.abort());
    await run.click();
    await expect(page.locator("#play-alert")).toBeVisible();
    await page.unroute("**/api/messages");
    await page.locator("#play-value").fill("  <b>Hello</b>  ");
    await run.click();
    await expect(result).toContainText('"<b>Hello</b>"');
    await expect(result.locator("b")).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test(language + " — search, reference and language switch", async ({ page }) => {
    await page.goto(base + "getting-started/");
    await page.locator("site-search button[data-open-modal]").click();
    await page.locator(".pagefind-ui__search-input").fill(fr ? "contrôleur" : "controller");
    await expect(page.locator(".pagefind-ui__result-link").first()).toBeVisible();
    await expect(page.locator(".pagefind-ui__message").first()).toContainText(fr ? "résultat" : "result");
    const link = page.locator(".pagefind-ui__result-link").first();
    await link.click();
    await expect(page.locator("html")).toHaveAttribute("lang", language);
    await page.goto(base + "api/");
    await page.locator("#Application summary").click();
    await expect(page.locator("#Application pre")).toContainText("listen(");
    await page.locator("starlight-lang-select select:visible").first()
      .selectOption(fr ? "/api/" : "/fr/api/");
    await expect(page.locator("html")).toHaveAttribute("lang", fr ? "en" : "fr");
  });

  test(language + " — mobile navigation and copy", async ({page, context}) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.setViewportSize({width: 375, height: 812});
    await page.goto(base);
    await page.locator("stele-install button").click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain("create-stele@1.0.1");
    await page.locator("button.menu").click();
    await page.locator('#site-menu a[href$="/playground/"]').click();
    await expect(page.locator("#play-value")).toBeVisible();
    for (const path of ["", "getting-started/", "api/", "validation/"]) {
      await page.goto(base + path);
      await page.evaluate(() => document.fonts.ready);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
    }
  });
}

test("serve only built assets and document the live endpoints", async ({request}) => {
  const schema = await (await request.get("/api/openapi.json")).json();
  expect(schema.info.version).toBe("1.0.1");
  expect(Object.keys(schema.paths)).toHaveLength(3);
  for (const path of ["/package.json", "/.env", "/src/application.ts", "/unknown-page/"]) {
    expect((await request.get(path)).status()).toBe(404);
  }
  expect((await request.get("/getting-started", {maxRedirects: 0})).status()).toBe(308);
});
