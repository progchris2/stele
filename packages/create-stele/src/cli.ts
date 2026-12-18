import * as p from "@clack/prompts";
import pc from "picocolors";
import { WebProject, type Template } from "./web";
import { scaffold, type PackageManager } from "./scaffold";
import { validateProjectName } from "./validate";

export type CliArguments = Readonly<{
  projectName?: string;
  template?: Template;
  pkgManager?: PackageManager;
  install?: boolean;
}>;

export function parseCliArguments(args: string[]): CliArguments {
  let projectName: string | undefined;
  let template: Template | undefined;
  let pkgManager: PackageManager | undefined;
  let install: boolean | undefined;

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (!argument) continue;

    if (!argument.startsWith("--")) {
      if (projectName) {
        throw new Error(`Argument inattendu: ${argument}`);
      }
      projectName = argument;
      continue;
    }

    if (argument === "--install") {
      install = true;
      continue;
    }
    if (argument === "--no-install") {
      install = false;
      continue;
    }
    if (argument === "--template") {
      const value = args[index + 1];
      if (!WebProject.isTemplate(value)) {
        throw new Error("--template doit valoir " + WebProject.names.join(", "));
      }
      template = value;
      index += 1;
      continue;
    }
    if (argument === "--package-manager") {
      const value = args[index + 1];
      if (value !== "bun" && value !== "npm" && value !== "pnpm") {
        throw new Error("--package-manager doit valoir bun, npm ou pnpm");
      }
      pkgManager = value;
      index += 1;
      continue;
    }

    throw new Error(`Option inconnue: ${argument}`);
  }

  return {
    ...(projectName ? { projectName } : {}),
    ...(template ? { template } : {}),
    ...(pkgManager ? { pkgManager } : {}),
    ...(install !== undefined ? { install } : {}),
  };
}

export async function run(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.length === 1 && (argv[0] === "--version" || argv[0] === "-v")) {
    console.log((await Bun.file(new URL("../package.json", import.meta.url)).json()).version);
    return;
  }
  if (argv.length === 1 && (argv[0] === "--help" || argv[0] === "-h")) {
    console.log("create-stele [project] [--template base|module|twig|inertia-vue|inertia-react|inertia-svelte] [--package-manager bun|npm|pnpm] [--install|--no-install]");
    return;
  }
  const cliArguments = parseCliArguments(argv);

  console.log("");
  p.intro(pc.bold(pc.cyan("🗿 create-stele")));

  const projectName = await resolveProjectName(cliArguments.projectName);
  const template =
    cliArguments.template ?? (await promptForTemplate());
  const pkgManager =
    cliArguments.pkgManager ?? (await promptForPackageManager());
  const shouldInstall =
    cliArguments.install ?? (await promptForInstallation());

  const spinner = p.spinner();
  spinner.start("Création du projet...");

  try {
    await scaffold({
      projectName,
      template,
      pkgManager,
      install: shouldInstall,
      onStep: (message) => spinner.message(message),
    });
  } catch (error) {
    spinner.stop("Erreur lors de la création du projet", 1);
    p.cancel(String(error));
    process.exit(1);
  }

  spinner.stop("Projet créé ✓");
  p.note(
    [
      `${pc.cyan("cd")} ${projectName}`,
      shouldInstall ? "" : `${pc.cyan(pkgManager)} install`,
      `${pc.cyan(pkgManager)} run dev`,
    ]
      .filter(Boolean)
      .join("\n"),
    "Prochaines étapes",
  );
  p.outro(`${pc.bold("Stele")} est prêt.`);
}

async function resolveProjectName(cliValue: string | undefined): Promise<string> {
  if (cliValue) {
    const error = validateProjectName(cliValue);
    if (error) {
      throw new Error(error);
    }
    return cliValue;
  }

  const answer = await p.text({
    message: "Project name",
    placeholder: "my-app",
    validate: validateProjectName,
  });
  if (p.isCancel(answer)) {
    p.cancel("Cancelled.");
    process.exit(0);
  }
  return answer;
}

async function promptForTemplate(): Promise<Template> {
  const answer = await p.select({
    message: "Template",
    options: [
      { value: "base", label: "Base", hint: "Serveur HTTP minimal + health check" },
      { value: "module", label: "Module", hint: "Base + un module exemple avec handler" },
      ...WebProject.choices,
    ],
  });
  if (p.isCancel(answer)) {
    p.cancel("Cancelled.");
    process.exit(0);
  }
  return answer as Template;
}

async function promptForPackageManager(): Promise<PackageManager> {
  const answer = await p.select({
    message: "Package manager",
    options: [
      { value: "bun", label: "bun", hint: "recommandé" },
      { value: "npm", label: "npm" },
      { value: "pnpm", label: "pnpm" },
    ],
  });
  if (p.isCancel(answer)) {
    p.cancel("Cancelled.");
    process.exit(0);
  }
  return answer as PackageManager;
}

async function promptForInstallation(): Promise<boolean> {
  const answer = await p.confirm({
    message: "Installer les dépendances maintenant ?",
    initialValue: true,
  });
  if (p.isCancel(answer)) {
    p.cancel("Cancelled.");
    process.exit(0);
  }
  return answer;
}
