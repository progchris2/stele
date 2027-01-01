import { mkdir, rm, writeFile } from "node:fs/promises";
import manifest from "../package.json";
import { addHexagonal, hexagonalOptions } from "./hexagonal";
import { WebProject, isWebTemplate, type Template } from "./web";
import { addExtensions, resolveExtensions, type Extension } from "./extensions";
import { dirname, join, resolve, sep } from "node:path";
import { renderTemplate } from "./template";
import type { ProjectTemplate } from "./template";
import { validateProjectName } from "./validate";

export type PackageManager = "bun" | "npm" | "pnpm";

export type ScaffoldOptions = {
  projectName: string;
  template: Template;
  pkgManager: PackageManager;
  install: boolean;
  extensions?: readonly Extension[];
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
  if (!WebProject.isTemplate(options.template))
    throw new Error("Invalid template");
  const extensions = resolveExtensions(options.extensions ?? []);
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
    throw new Error(
      "Le répertoire cible doit rester dans le répertoire courant.",
    );
  }

  options.onStep("Création des répertoires...");
  await createTargetDirectory(targetDir);

  try {
    await createDirectories(targetDir, options.template);

    options.onStep("Génération des fichiers...");
    const storage = hexagonalOptions(options.extensions ?? []);
    const context: ProjectTemplate = {
      projectName: options.projectName,
      pkgManager: options.pkgManager,
      architecture: isWebTemplate(options.template) ? "base" : options.template,
      persistence: storage.drivers[0] ?? "memory",
      drivers: storage.drivers,
      hexagonal: options.template === "hexagonal" ? storage : undefined,
      coreDependency:
        options.coreDependency ??
        (extensions.has("orm")
          ? manifest.stele.ormCoreRange
          : options.template === "hexagonal"
            ? manifest.stele.hexagonalCoreRange
            : undefined),
    };
    await writeFiles(targetDir, options.template, context, extensions);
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
  template: Template,
): Promise<void> {
  const dirs = [join(root, "src")];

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
  template: Template,
  context: ProjectTemplate,
  extensions: ReadonlySet<Extension>,
): Promise<void> {
  const files: Record<string, string> = {
    "package.json": renderTemplate("package.json", context),
    "tsconfig.json": renderTemplate("tsconfig.json", context),
    "stele.config.ts": renderTemplate("stele.config.ts", context),
    "bunfig.toml": renderTemplate("bunfig.toml", context),
    ".gitignore": renderTemplate("gitignore", context),
    ".env.example": renderTemplate("env.example", context),
    "main.ts": renderTemplate("main.ts", context),
    "inspect.ts": renderTemplate("inspect.ts", context),
    "application.test.ts": renderTemplate("application.test.ts", context),
    "src/Application.ts": renderTemplate(
      isWebTemplate(template) ? "app-base.ts" : `app-${template}.ts`,
      context,
    ),
    "README.md": renderTemplate("README.md", context),
  };

  if (template === "module") {
    for (const component of ["module", "routes", "controller", "service"]) {
      const file = `hello.${component}.ts`;
      files[`src/modules/hello/${file}`] = renderTemplate(file, context);
    }
  }

  if (context.hexagonal) await addHexagonal(files, context.hexagonal.drivers);
  if (isWebTemplate(template)) await new WebProject(template).addTo(files);
  addExtensions(files, extensions, context.coreDependency, template);

  for (const [filePath, content] of Object.entries(files)) {
    const destination = join(root, filePath);
    if (!destination.startsWith(`${root}${sep}`)) {
      throw new Error(
        `Le fichier généré sort du répertoire cible: ${filePath}`,
      );
    }
    await mkdir(dirname(destination), { recursive: true });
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
  const [exitCode, stderr] = await Promise.all([process.exited, stderrPromise]);

  if (exitCode !== 0) {
    throw new Error(`${pkgManager} install a échoué:\n${stderr}`);
  }
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
