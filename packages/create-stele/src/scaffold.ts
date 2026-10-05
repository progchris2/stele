import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { renderTemplate } from "./template";
import type { ProjectTemplate } from "./template";

export type ScaffoldOptions = {
  projectName: string;
  template: "base" | "module";
  pkgManager: "bun" | "npm" | "pnpm";
  install: boolean;
  onStep: (msg: string) => void;
};

export async function scaffold(options: ScaffoldOptions): Promise<void> {
  const { projectName, template, pkgManager, install, onStep } = options;
  const targetDir = join(process.cwd(), projectName);

  onStep("Création des répertoires...");
  await createDirectories(targetDir, template);

  onStep("Génération des fichiers...");
  const ctx: ProjectTemplate = { projectName, pkgManager };
  await writeFiles(targetDir, template, ctx);

  if (install) {
    onStep(`Installation des dépendances (${pkgManager})...`);
    await runInstall(targetDir, pkgManager);
  }
}

async function createDirectories(
  root: string,
  template: "base" | "module",
): Promise<void> {
  const dirs = [
    root,
    join(root, "src"),
    join(root, "src", "conf"),
    join(root, "src", "conf", "routes"),
  ];

  if (template === "module") {
    dirs.push(
      join(root, "src", "modules"),
      join(root, "src", "modules", "hello"),
    );
  }

  for (const dir of dirs) {
    await mkdir(dir, { recursive: true });
  }
}

async function writeFiles(
  root: string,
  template: "base" | "module",
  ctx: ProjectTemplate,
): Promise<void> {
  const files: Record<string, string> = {
    "package.json": renderTemplate("package.json", ctx),
    "tsconfig.json": renderTemplate("tsconfig.json", ctx),
    "bunfig.toml": renderTemplate("bunfig.toml", ctx),
    ".gitignore": renderTemplate("gitignore", ctx),
    ".env.example": renderTemplate("env.example", ctx),
    "main.ts": renderTemplate(template === "module" ? "main-module.ts" : "main-base.ts", ctx),
    "src/conf/routes/routes.yml": renderTemplate(
      template === "module" ? "routes-module.yml" : "routes-base.yml",
      ctx,
    ),
    "README.md": renderTemplate("README.md", ctx),
  };

  if (template === "module") {
    files["src/modules/hello/hello.module.ts"] = renderTemplate("hello.module.ts", ctx);
    files["src/modules/hello/hello.handler.ts"] = renderTemplate("hello.handler.ts", ctx);
  }

  for (const [filePath, content] of Object.entries(files)) {
    await writeFile(join(root, filePath), content, "utf8");
  }
}

async function runInstall(
  cwd: string,
  pkgManager: "bun" | "npm" | "pnpm",
): Promise<void> {
  const proc = Bun.spawn([pkgManager, "install"], {
    cwd,
    stdout: "ignore",
    stderr: "pipe",
  });

  const exitCode = await proc.exited;

  if (exitCode !== 0) {
    const stderr = await new Response(proc.stderr).text();
    throw new Error(`${pkgManager} install a échoué:\n${stderr}`);
  }
}
