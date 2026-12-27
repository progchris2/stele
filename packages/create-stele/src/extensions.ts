import manifest from "../package.json";
import { isWebTemplate, type Template } from "./web";

const choices = [
  {
    value: "database",
    label: "stele-database",
    hint: "SQL · SQLite, PostgreSQL ou MySQL",
  },
  {
    value: "orm",
    label: "stele-orm",
    hint: "Entités et migrations · inclut stele-database",
  },
  {
    value: "mongodb",
    label: "stele-mongodb",
    hint: "MongoDB · compatible avec SQL",
  },
  {
    value: "view",
    label: "stele-view",
    hint: "Rendu à configurer, sans modifier les routes",
  },
] as const;

export type Extension = (typeof choices)[number]["value"];

export function extensionChoices(template: Template) {
  return choices.filter(
    ({ value }) => value !== "view" || !isWebTemplate(template),
  );
}

export function parseExtensions(value?: string): Extension[] {
  return (value ?? "").split(",").map((token) => {
    const name = token.trim();
    const choice = choices.find((c) => name === c.value || name === c.label);
    if (!choice)
      throw new Error(
        "--with attend une liste de paquets parmi " +
          choices.map((c) => c.value).join(", "),
      );
    return choice.value;
  });
}

// Share the dependency rule between prompts, flags and programmatic callers.
export function resolveExtensions(requested: readonly Extension[]) {
  const selected = new Set(requested);
  for (const key of selected) {
    if (!choices.some((c) => c.value === key))
      throw new Error("Extension Stele inconnue");
  }
  if (selected.has("orm")) selected.add("database");
  return selected;
}

export function addExtensions(
  files: Record<string, string>,
  selected: ReadonlySet<Extension>,
  coreDependency?: string,
  template?: Template,
) {
  if (!selected.size) return;
  const pkg = JSON.parse(files["package.json"]!);
  const versions = manifest.stele;
  const hexagonal = template === "hexagonal";
  if (selected.has("database") || selected.has("mongodb")) {
    pkg.dependencies["stele-core"] =
      coreDependency ?? versions.persistenceCoreRange;
    if (!hexagonal)
      files["README.md"] +=
        "\n## Persistance\n\nLe projet démarre sans connexion. Pour activer la persistance, copie les variables utiles de `.env.example` dans `.env` et garde les identifiants hors du dépôt.\n";
  }
  for (const { value, label } of choices) {
    if (!selected.has(value) || Object.hasOwn(pkg.dependencies, label))
      continue;
    pkg.dependencies[label] = versions[`${value}Range`];
    switch (value) {
      case "database":
        files[".env.example"] += "DATABASE_URL=sqlite://./app.sqlite\n";
        files[".gitignore"] += "app.sqlite\napp.sqlite-*\n";
        if (!hexagonal)
          files["README.md"] +=
            "\n- **stele-database** · Configure `DATABASE_URL` pour SQLite, PostgreSQL ou MySQL. Injecte `DatabaseService` dans un service pour accéder aux tables. Ajoute `DatabaseProbe` aux sondes pour vérifier la connexion.\n";
        break;
      case "orm":
        if (!hexagonal)
          files["README.md"] +=
            "- **stele-orm** · Déclare tes entités, puis crée `stele-orm.config.ts` avec `entities`, `dialect` et `directory`. Avec Stele Core 1.2 ou supérieur, lance `bun run stele migration:generate init --persistence orm`, relis le SQL et vérifie la base cible avant `bun run stele migration:up --persistence orm`.\n";
        break;
      case "mongodb":
        files[".env.example"] +=
          "MONGODB_URL=mongodb://127.0.0.1:27017/stele\n";
        if (!hexagonal)
          files["README.md"] +=
            "- **stele-mongodb** · Renseigne `MONGODB_URL` avec le nom de la base et injecte `MongoService` pour accéder aux collections. La sonde `MongoProbe` peut vérifier la connexion.\n";
        break;
      case "view": {
        // View exports Fetch types. Match the web templates without adding Vite.
        const ts = JSON.parse(files["tsconfig.json"]!);
        ts.compilerOptions.lib.push("DOM", "DOM.Iterable");
        files["tsconfig.json"] = JSON.stringify(ts, null, 2) + "\n";
        files["README.md"] +=
          "\n## Stele View\n\nLe paquet `stele-view` est disponible. Importe `View` depuis `stele-view/twig` ou `Inertia` depuis `stele-view/inertia` dans tes contrôleurs. Configure les routes et le client selon tes besoins.\n";
        break;
      }
    }
  }
  files["package.json"] = JSON.stringify(pkg, null, 2) + "\n";
}
