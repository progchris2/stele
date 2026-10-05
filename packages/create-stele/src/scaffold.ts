import { mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { renderTemplate } from "./template";
import type { ProjectTemplate } from "./template";
import { validateProjectName } from "./validate";

export type PackageManager = "bun" | "npm" | "pnpm";

export type ScaffoldOptions = {
  projectName: string;
  template: "base" | "module";
  pkgManager: PackageManager;
  install: boolean;
  coreDependency?: string;
  onStep: (msg: string) => void;
};

export type ScaffoldRuntime = Readonly<{
  cwd?: string;
  installDependencies?: (
    cwd: string,
    pkgManager: PackageManager,
  ) => Promise<void>;
}>;

export async function scaffold(
  options: ScaffoldOptions,
  runtime: ScaffoldRuntime = {},
): Promise<void> {
  const validationError = validateProjectName(options.projectName);
  if (validationError) {
    throw new Error(validationError);
  }

  const workingDirectory = resolve(runtime.cwd ?? process.cwd());
  const targetDir = resolve(workingDirectory, options.projectName);
  if (
    targetDir === workingDirectory ||
    !targetDir.startsWith(`${workingDirectory}${sep}`)
  ) {
    throw new Error("Le répertoire cible doit rester dans le répertoire courant.");
  }

  options.onStep("Création des répertoires...");
  await createTargetDirectory(targetDir);

  try {
    await createDirectories(targetDir, options.template);

    options.onStep("Génération des fichiers...");
    const context: ProjectTemplate = {
      projectName: options.projectName,
      pkgManager: options.pkgManager,
      ...(options.coreDependency
        ? { coreDependency: options.coreDependency }
        : {}),
    };
    await writeFiles(targetDir, options.template, context);
  } catch (error) {
    await rm(targetDir, { recursive: true, force: true });
    throw error;
  }

  if (options.install) {
    options.onStep(`Installation des dépendances (${options.pkgManager})...`);
    const installDependencies = runtime.installDependencies ?? runInstall;
    await installDependencies(targetDir, options.pkgManager);
  }
}

async function createTargetDirectory(targetDir: string): Promise<void> {
  try {
    await mkdir(targetDir);
  } catch (error) {
    if (isNodeError(error) && error.code === "EEXIST") {
      throw new Error(`Le répertoire cible existe déjà: ${targetDir}`, {
        cause: error,
      });
    }
    throw error;
  }
}

async function createDirectories(
  root: string,
  template: "base" | "module",
): Promise<void> {
  const dirs = [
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
    await mkdir(dir);
  }
}

async function writeFiles(
  root: string,
  template: "base" | "module",
  context: ProjectTemplate,
): Promise<void> {
  const files: Record<string, string> = {
    "package.json": renderTemplate("package.json", context),
    "tsconfig.json": renderTemplate("tsconfig.json", context),
    "bunfig.toml": renderTemplate("bunfig.toml", context),
    ".gitignore": renderTemplate("gitignore", context),
    ".env.example": renderTemplate("env.example", context),
    "main.ts": renderTemplate(
      template === "module" ? "main-module.ts" : "main-base.ts",
      context,
    ),
    "src/conf/routes/routes.yml": renderTemplate(
      template === "module" ? "routes-module.yml" : "routes-base.yml",
      context,
    ),
    "README.md": renderTemplate("README.md", context),
  };

  if (template === "module") {
    files["src/modules/hello/hello.module.ts"] = renderTemplate(
      "hello.module.ts",
      context,
    );
    files["src/modules/hello/hello.handler.ts"] = renderTemplate(
      "hello.handler.ts",
      context,
    );
  }

  for (const [filePath, content] of Object.entries(files)) {
    const destination = join(root, filePath);
    if (!destination.startsWith(`${root}${sep}`)) {
      throw new Error(`Le fichier généré sort du répertoire cible: ${filePath}`);
    }
    await writeFile(destination, content, { encoding: "utf8", flag: "wx" });
  }
}

async function runInstall(
  cwd: string,
  pkgManager: PackageManager,
): Promise<void> {
  const process = Bun.spawn([pkgManager, "install"], {
    cwd,
    stdout: "ignore",
    stderr: "pipe",
  });
  const stderrPromise = new Response(process.stderr).text();
  const [exitCode, stderr] = await Promise.all([
    process.exited,
    stderrPromise,
  ]);

  if (exitCode !== 0) {
    throw new Error(`${pkgManager} install a échoué:\n${stderr}`);
  }
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
