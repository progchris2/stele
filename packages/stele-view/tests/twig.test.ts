import { beforeEach, afterEach, describe, it, expect } from "vitest";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { View, ViewComponent, TwigFilter } from "../src/twig";
import { Vite } from "../src/vite";

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "stele-templates-"));
});
afterEach(async () => {
  await rm(directory, { force: true, recursive: true });
});
const save = (name: string, src: string) =>
  writeFile(join(directory, name + ".twig"), src);
const unsafe = "<b>Joe & Joy</b>";
const escaped = "&lt;b&gt;Joe &amp; Joy&lt;/b&gt;";

describe("Twig", () => {
  it.each([
    ["{{ name }}"],
    ['{% extends "base.twig" %}{% block slot %}{{ name }}{% endblock %}'],
    [
      '{% embed "base.twig" %}{% block slot %}{{ name }}{% endblock %}{% endembed %}',
    ],
    ['{% include "label.twig" %}'],
    [
      "{% macro hello(value) %}{{ value }}{% endmacro %}{% import _self as ui %}{{ ui.hello(name) }}",
    ],
    ["{% for value in [name] %}{{ value }}{% endfor %}"],
    ['{{ flag ? name : "anonymous" }}'],
  ])("escapes untrusted text exactly once in %s", async (source) => {
    await save("base", "{% block slot %}default{% endblock %}");
    await save("label", "{{ name }}");
    await save("page", source);
    const view = new View({ directory });
    await view.start();
    expect(await view.html("page", { name: unsafe, flag: true })).toBe(escaped);
    await view.stop();
  });

  it("supports class components, filters and response headers", async () => {
    class Label extends ViewComponent {
      readonly template = "label";
      data() {
        return { name: "Tom & Jerry" };
      }
    }
    class Badge extends TwigFilter {
      readonly name = "badge";
      apply(input: unknown) {
        return "[" + input + "]";
      }
    }
    await save("label", "{{ name|badge }}");
    const view = new View({ directory, filters: [new Badge()] });
    const response = await view.render(
      new Label(),
      {},
      { status: 201, headers: { "X-Page": "A" } },
    );
    expect(response.status).toBe(201);
    expect(response.headers.get("content-type")).toContain("text/html");
    expect(response.headers.get("X-Page")).toBe("A");
    expect(await response.text()).toBe("[Tom &amp; Jerry]");
  });

  it("checks syntax before serving and preserves a valid snapshot during a failed reload", async () => {
    const view = new View({ directory });
    await save("index", "before");
    await view.start();
    await save("index", "{% if %}");
    await expect(view.reload()).rejects.toThrow("index.twig");
    expect(await view.html("index")).toBe("before");
    await save("index", "after");
    await view.reload();
    expect(await view.html("index")).toBe("after");
    await view.stop();
    const dev = new View({ directory, reload: true });
    expect(await dev.html("index")).toBe("after");
    await save("index", "changed");
    expect(await dev.html("index")).toBe("changed");
  });

  it("isolates concurrent renders, rejects unknown paths, symlinks and missing variables", async () => {
    await save("profile", "{{ name }}");
    await symlink(
      join(directory, "profile.twig"),
      join(directory, "alias.twig"),
    );
    const view = new View({ directory });
    const names = Array.from({ length: 36 }, (_, i) => "person" + i);
    expect(
      await Promise.all(names.map((name) => view.html("profile", { name }))),
    ).toEqual(names);
    for (const id of [
      "../profile",
      "/profile",
      "alias",
      "missing",
      "profile",
      "constructor",
    ])
      await expect(view.html(id)).rejects.toThrow();
  });

  it("uses the corrected Locutus functions for Twig filters", async () => {
    await save(
      "test",
      '{{ max(1,7) }} {{ 3.14|number_format(1) }} {{ " foo "|trim|upper }} {{ "a b"|url_encode }} {{ [1,2]|merge([3])|join(",") }}',
    );
    expect(await new View({ directory }).html("test")).toBe(
      "7 3.1 FOO a%20b 1,2,3",
    );
  });
});

describe("Vite", () => {
  it("follows imported styles once and permits only files from the manifest", async () => {
    await mkdir(join(directory, "assets"));
    await mkdir(join(directory, ".vite"));
    const path = join(directory, ".vite/manifest.json");
    await writeFile(
      path,
      JSON.stringify({
        app: {
          file: "assets/app.js",
          imports: ["shared"],
          css: ["assets/app.css"],
        },
        shared: {
          file: "assets/chunk.js",
          imports: ["app"],
          css: ["assets/app.css", "assets/chunk.css"],
        },
      }),
    );
    for (const file of [
      "app.js",
      "app.css",
      "chunk.css",
      "chunk.js",
      "hidden.js",
    ])
      await writeFile(join(directory, "assets", file), file);
    const vite = new Vite(directory);
    await vite.start();
    expect(vite.entry("app").styles).toEqual([
      "/assets/app.css",
      "/assets/chunk.css",
    ]);
    expect(await vite.serve("/assets/app.js").text()).toBe("app.js");
    expect(() => vite.serve("/assets/hidden.js")).toThrow();
    expect(() => vite.entry("missing")).toThrow();
    await writeFile(
      path,
      JSON.stringify({ app: { file: "assets/../.vite/manifest.json" } }),
    );
    await expect(vite.start()).rejects.toThrow("Invalid Vite asset");
  });
});
