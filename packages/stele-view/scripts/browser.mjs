import { chromium } from "playwright";
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { join } from "node:path";

class BrowserChecks {
  constructor(browser) {
    this.browser = browser;
  }

  async run(kind, root) {
    const listener = createServer().listen(0, "127.0.0.1");
    await once(listener, "listening");
    const port = String(listener.address().port);
    await new Promise((resolve) => listener.close(resolve));
    const origin = "http://127.0.0.1:" + port;
    const page = await this.browser.newPage({
      viewport: { width: 375, height: 812 },
    });
    const errors = [];
    page.setDefaultTimeout(6000);
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("response", (r) => {
      if (r.status() >= 400) errors.push(r.status() + " " + r.url());
    });
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text().slice(0, 170));
    });
    const child = spawn("bun", ["main.ts"], {
      cwd: join(root, "demo-" + kind),
      stdio: ["ignore", "ignore", "inherit"],
      env: {
        ...process.env,
        HOST: "127.0.0.1",
        PORT: port,
        APP_ORIGIN: origin,
        NODE_ENV: "production",
      },
    });
    const exit = once(child, "exit");
    try {
      for (let attempt = 0; attempt < 80; attempt++) {
        if (child.exitCode !== null) throw new Error("Server failed to start");
        if (
          await fetch(origin + "/health/ready").then(
            (r) => r.ok,
            () => false,
          )
        )
          break;
        await sleep(100);
      }
      const initial = await page.goto(origin + "/");
      assert.equal(initial.status(), 200);
      assert.ok(
        initial.headers()["content-security-policy"].includes("'self'"),
      );
      await page.waitForSelector("main h1");
      if (kind === "twig") await this.twig(page);
      else await this.inertia(page);
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth),
        375,
      );
      assert.deepEqual(errors, []);
      console.log("Browser passed:", kind);
    } catch (error) {
      console.error(
        kind,
        errors,
        (await page.locator("body").innerText()).slice(0, 270),
      );
      throw error;
    } finally {
      await page.close();
      child.kill("SIGTERM");
      const timeout = setTimeout(() => child.kill("SIGKILL"), 5000);
      await exit;
      clearTimeout(timeout);
    }
  }

  async twig(page) {
    const counter = page.locator("note-count output");
    await counter.waitFor({ state: "visible" });
    await page.evaluate(() => {
      const count = document.querySelector("note-count");
      count.setAttribute("limit", "100");
      count.remove();
      document.querySelector("form").append(count);
      window.changes = 0;
      count.addEventListener("count-change", () => window.changes++);
    });
    const note = "<b>Nouvelle note</b>";
    await page.fill("#note", note);
    assert.equal(await counter.textContent(), note.length + " / 100");
    assert.equal(await page.evaluate(() => window.changes), 1);
    await page.click("form button");
    await page.waitForSelector("article");
    assert.equal(await page.locator("article").textContent(), note);
    assert.equal(await page.locator("article b").count(), 0);
    await page.reload();
    assert.equal(await page.locator("article").count(), 1);
    const longNote = "a".repeat(120);
    await page.fill("#note", longNote);
    await page.click("form button");
    await page.getByText(longNote, { exact: true }).waitFor();
  }

  async inertia(page) {
    assert.equal(await page.locator("article").count(), 3);
    await page.evaluate(() => {
      window.firstDocument = true;
    });
    const json = page.waitForResponse(
      (r) => r.headers()["x-inertia"] === "true",
    );
    await page.locator("article button").first().click();
    const response = await json;
    assert.equal(response.status(), 200);
    await page.getByText("All workshops", { exact: true }).waitFor();
    assert.equal(await page.locator("article").count(), 1);
    await page.locator("main a").click();
    await page.waitForFunction(
      () => document.querySelectorAll("article").length === 3,
    );
    assert.equal(await page.locator("strong").textContent(), "Saved");
    assert.equal(await page.evaluate(() => window.firstDocument), true);
  }
}

const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL });
try {
  const checks = new BrowserChecks(browser);
  for (const kind of process.argv.slice(3))
    await checks.run(kind, process.argv[2]);
} finally {
  await browser.close();
}
