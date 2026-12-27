import { test, expect } from "@playwright/test";
import site from "../package.json" with { type: "json" };
import playground from "../../playground/package.json" with { type: "json" };

const pages = "http://127.0.0.1:4647/stele";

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
    await page.goto(pages + base + "getting-started/");
    await page.locator("site-search button[data-open-modal]").click();
    await page.locator(".pagefind-ui__search-input").fill(fr ? "contrôleur" : "controller");
    await expect(page.locator(".pagefind-ui__result-link").first()).toBeVisible();
    await expect(page.locator(".pagefind-ui__message").first()).toContainText(fr ? "résultat" : "result");
    const link = page.locator(".pagefind-ui__result-link").first();
    await expect(link).toHaveAttribute("href", new RegExp("^/stele" + base));
    await link.click();
    await expect(page.locator("html")).toHaveAttribute("lang", language);
    await page.goto(pages + base + "api/");
    await page.locator("#Application summary").click();
    await expect(page.locator("#Application pre")).toContainText("listen(");
    await page.locator("starlight-lang-select select:visible").first()
      .selectOption(fr ? "/stele/api/" : "/stele/fr/api/");
    await expect(page.locator("html")).toHaveAttribute("lang", fr ? "en" : "fr");
  });

  test(language + " — validation, keyboard navigation and complete registration test", async ({page}) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(pages + base);
    await expect(page.locator("#sample-Signup")).toBeVisible();
    await page.locator('input[name="signup"][value="Signup"]').focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.locator("#sample-Accounts")).toBeVisible();
    for (const name of ["Routes", "Signup", "Accounts", "RegistrationOpen", "Receipt", "Users", "test"]) {
      await page.locator('input[name="signup"][value="' + name + '"]').check();
      await expect(page.locator("#sample-" + name)).toBeVisible();
      await expect(page.locator(".sources > [data-part]:visible")).toHaveCount(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
    }
    await page.locator('.signup a[href$="#registration"]').click();
    await expect(page.locator('[data-test-id="registration"]')).toContainText('test("POST /users"');
    await page.goto(pages + base + "why-stele/");
    await expect(page.locator('main a[href$="benchmarks/"]').last()).toBeVisible();
  });

  test(language + " — mobile navigation and copy", async ({page, context}) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.setViewportSize({width: 375, height: 812});
    await page.goto(pages + base);
    const logo = page.locator(".brand img");
    await expect(logo).toHaveAttribute("src", "/stele/stele.webp");
    await expect.poll(() => logo.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    await expect(page.locator(".requirements")).toContainText("Bun ≥ 1.4.2");
    await expect(page.locator(".requirements")).toContainText("127.0.0.1:4444");
    await expect(page.locator(".verified a")).toHaveAttribute("href", "/stele" + base + "examples/");
    await expect(page.locator("[data-stele-view] a")).toHaveAttribute("href", "/stele" + base + "view/");
    for (const token of await page.locator("stele-install bdi").all()) {
      expect(await token.evaluate(el => el.getClientRects().length)).toBe(1);
    }
    await page.locator("stele-install button").click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("bunx create-stele@" + site.devDependencies["create-stele"] + " demo --template module --package-manager bun --install");
    await page.locator("button.menu").click();
    await page.locator('#site-menu a[href$="/examples/"]').click();
    await expect(page).toHaveURL(pages + base + "examples/");
    const copy = page.locator('[data-example-id="hello"] [data-source] button[data-code]');
    await copy.click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain("class Demo extends Application");
    for (const path of ["", "getting-started/", "api/", "validation/", "examples/", "view/", "cli/", "persistence/", "configuration/", "limits/", "openapi/", "middleware/"]) {
      await page.goto(pages + base + path);
      await page.evaluate(() => document.fonts.ready);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
    }
  });
}

test("French header fits tablet widths with and without the playground", async ({page}) => {
  for (const prefix of ["", pages]) {
    await page.goto(prefix + "/fr/");
    await page.evaluate(() => document.fonts.ready);
    for (const width of [800, 900, 992, 1024, 1168]) {
      await page.setViewportSize({ width, height: 800 });
      const fits = await page.locator(".site-bar").evaluate(bar => {
        const nav = bar.querySelector(".site-links")!;
        const tools = bar.querySelector(".tools")!;
        return nav.getBoundingClientRect().height <= bar.getBoundingClientRect().height &&
          tools.getBoundingClientRect().right <= bar.getBoundingClientRect().right + 1;
      });
      expect(fits, page.url() + " at " + width + "px").toBe(true);
    }
  }
});

test("GitHub Pages contains the API description and no live routes", async ({request}) => {
  const schema = await (await request.get(pages + "/api/openapi.json")).json();
  expect(schema.info.version).toBe(playground.dependencies["stele-core"]);
  for (const path of ["/playground/", "/fr/playground/", "/api/users/1", "/health/ready"]) {
    expect((await request.get(pages + path)).status(), path).toBe(404);
  }
});

test("serve only built assets and document the live endpoints", async ({request}) => {
  const schema = await (await request.get("/api/openapi.json")).json();
  expect(schema.info.version).toBe(playground.dependencies["stele-core"]);
  expect(Object.keys(schema.paths)).toHaveLength(3);
  for (const path of ["/package.json", "/.env", "/src/application.ts", "/unknown-page/"]) {
    expect((await request.get(path)).status()).toBe(404);
  }
  expect((await request.get("/getting-started", {maxRedirects: 0})).status()).toBe(308);
});
