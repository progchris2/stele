import { readFile } from "node:fs/promises";
import manifest from "../package.json";

const clients = {
  twig: {},
  "inertia-vue": { "@inertiajs/vue3": "3.12.0", vue: "3.5.47" },
  "inertia-react": {
    "@inertiajs/react": "3.12.0",
    react: "19.3.1",
    "react-dom": "19.3.1",
  },
  "inertia-svelte": { "@inertiajs/svelte": "3.12.0", svelte: "5.61.1" },
};
type WebTemplate = keyof typeof clients;
const apiTemplates = ["base", "module", "hexagonal"] as const;
export type Template = (typeof apiTemplates)[number] | WebTemplate;

export function isWebTemplate(template: Template): template is WebTemplate {
  return Object.hasOwn(clients, template);
}

export class WebProject {
  static readonly names = [...apiTemplates, ...Object.keys(clients)];
  static readonly choices = Object.keys(clients).map((value) => ({
    value,
    label: value,
    hint: "Stele View + Vite",
  }));
  static isTemplate(value: string | undefined): value is Template {
    return typeof value === "string" && this.names.includes(value);
  }

  constructor(private readonly kind: WebTemplate) {}

  async addTo(files: Record<string, string>) {
    const twig = this.kind === "twig";
    const react = this.kind === "inertia-react";
    const svelte = this.kind === "inertia-svelte";
    const pkg = JSON.parse(files["package.json"]!);
    Object.assign(
      pkg.dependencies,
      { "stele-view": manifest.stele.viewRange },
      clients[this.kind],
    );
    if (!twig) pkg.dependencies.zod = "4.6.7";
    Object.assign(
      pkg.devDependencies,
      { vite: "8.4.4" },
      react ? { "@types/react": "19.3.4", "@types/react-dom": "19.3.0" } : {},
      svelte ? { "@sveltejs/vite-plugin-svelte": "7.3.3" } : {},
    );
    Object.assign(pkg.scripts, {
      build: "vite build",
      dev: "vite build && NODE_ENV=development bun --watch main.ts",
      "dev:assets": "vite build --watch",
      test: "vite build && bun test",
    });
    const ts = JSON.parse(files["tsconfig.json"]!);
    ts.compilerOptions.lib.push("DOM", "DOM.Iterable");
    ts.compilerOptions.types.push("vite/client");
    if (react) {
      ts.compilerOptions.jsx = "react-jsx";
      ts.include.push("**/*.tsx");
    }
    files["tsconfig.json"] = JSON.stringify(ts, null, 2) + "\n";
    files["package.json"] = JSON.stringify(pkg, null, 2) + "\n";

    const entry = react ? "client/app.tsx" : "client/app.ts";
    const sources: Record<string, string> = {
      "src/Application.ts": "shared/Application.ts",
      "src/Page.ts": twig ? "twig/Page.ts" : "inertia/Page.ts",
      "client/style.css": "shared/style.css",
      [entry]: this.kind + (react ? "/app.tsx" : "/app.ts"),
    };
    if (twig)
      for (const name of ["layout", "index"])
        sources["views/" + name + ".twig"] = "twig/" + name + ".twig";
    if (this.kind === "inertia-vue")
      sources["client/pages/Agenda.ts"] = "inertia-vue/Agenda.ts";
    if (svelte)
      sources["client/Agenda.svelte"] = "inertia-svelte/Agenda.svelte";
    for (const [file, source] of Object.entries(sources)) {
      files[file] = (
        await readFile(
          new URL("../templates/" + source, import.meta.url),
          "utf8",
        )
      ).replaceAll("__ENTRY__", entry);
    }
    files["vite.config.ts"] = [
      'import { defineConfig } from "vite";',
      ...(svelte
        ? ['import { svelte } from "@sveltejs/vite-plugin-svelte";']
        : []),
      "export default defineConfig({",
      ...(svelte ? ["  plugins: [svelte()],"] : []),
      '  build: { manifest: true, rolldownOptions: { input: "' +
        entry +
        '" } },',
      "});",
      "",
    ].join("\n");
    files["README.md"] +=
      "\n## Stele View\n\nRun `bun run dev` and visit http://127.0.0.1:4444/. Run `bun run dev:assets` separately to watch the client. Reload the browser after the build. Use `bun run build` before `bun start`. Set APP_ORIGIN to your HTTPS origin for production. The demonstration uses process-local sessions.\n";
    files[".env.example"] += "APP_ORIGIN=http://127.0.0.1:4444\n";
  }
}
