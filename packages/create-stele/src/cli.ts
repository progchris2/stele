import * as p from "@clack/prompts";
import pc from "picocolors";
import { scaffold } from "./scaffold";
import { validateProjectName } from "./validate";

export async function run(): Promise<void> {
  const cliArg = process.argv[2];

  console.log("");
  p.intro(pc.bold(pc.cyan("🗿 create-stele")));

  // ── Project name ──────────────────────────────────────────────────────────
  let projectName: string;

  if (cliArg) {
    const error = validateProjectName(cliArg);
    if (error) {
      p.cancel(error);
      process.exit(1);
    }
    projectName = cliArg;
  } else {
    const answer = await p.text({
      message: "Project name",
      placeholder: "my-app",
      validate: validateProjectName,
    });

    if (p.isCancel(answer)) {
      p.cancel("Cancelled.");
      process.exit(0);
    }

    projectName = answer as string;
  }

  // ── Template ──────────────────────────────────────────────────────────────
  const template = await p.select({
    message: "Template",
    options: [
      { value: "base", label: "Base", hint: "Server HTTP minimal + health check" },
      { value: "module", label: "Module", hint: "Base + un module exemple avec handler" },
    ],
  });

  if (p.isCancel(template)) {
    p.cancel("Cancelled.");
    process.exit(0);
  }

  // ── Package manager ───────────────────────────────────────────────────────
  const pkgManager = await p.select({
    message: "Package manager",
    options: [
      { value: "bun", label: "bun", hint: "recommandé" },
      { value: "npm", label: "npm" },
      { value: "pnpm", label: "pnpm" },
    ],
  });

  if (p.isCancel(pkgManager)) {
    p.cancel("Cancelled.");
    process.exit(0);
  }

  // ── Install ───────────────────────────────────────────────────────────────
  const shouldInstall = await p.confirm({
    message: "Installer les dépendances maintenant ?",
    initialValue: true,
  });

  if (p.isCancel(shouldInstall)) {
    p.cancel("Cancelled.");
    process.exit(0);
  }

  // ── Scaffold ──────────────────────────────────────────────────────────────
  const spinner = p.spinner();
  spinner.start("Création du projet...");

  try {
    await scaffold({
      projectName,
      template: template as "base" | "module",
      pkgManager: pkgManager as "bun" | "npm" | "pnpm",
      install: shouldInstall as boolean,
      onStep: (msg) => spinner.message(msg),
    });
  } catch (err) {
    spinner.stop("Erreur lors de la création du projet", 1);
    p.cancel(String(err));
    process.exit(1);
  }

  spinner.stop("Projet créé ✓");

  // ── Next steps ────────────────────────────────────────────────────────────
  p.note(
    [
      `${pc.cyan("cd")} ${projectName}`,
      shouldInstall ? "" : `${pc.cyan(pkgManager as string)} install`,
      `${pc.cyan(pkgManager as string)} run dev`,
    ]
      .filter(Boolean)
      .join("\n"),
    "Prochaines étapes",
  );

  p.outro(
    `${pc.bold("Stele")} est prêt. ${pc.dim("https://github.com/stele-js/stele")}`,
  );
}
