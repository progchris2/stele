import manifest from "../package.json";
import type { hexagonalOptions } from "./hexagonal";

export type ProjectTemplate = {
  projectName: string;
  pkgManager: string;
  coreDependency?: string;
  architecture?: "base" | "module" | "hexagonal";
  persistence?: string;
  drivers?: readonly string[];
  hexagonal?: ReturnType<typeof hexagonalOptions>;
};

const templates: Record<string, (ctx: ProjectTemplate) => string> = {
  "stele.config.ts": ({ architecture, persistence, drivers }) => {
    const settings = `  architecture: "${architecture}",
  persistence: "${persistence}",
  drivers: ${JSON.stringify(drivers ?? [])},
  templates: "./.stele/templates",`;
    if (!drivers?.includes("orm")) return `export default {
${settings}
} as const;
`;
    const hexagonal = architecture === "hexagonal";
    return `import { defineConfig } from "stele-core/cli";
${hexagonal ? 'import { UserEntity } from "./src/infrastructure/persistence/entities/UserEntity";\n' : ''}
const url = process.env.DATABASE_URL ?? "sqlite://./app.sqlite";

export default defineConfig({
${settings}
  orm: {
    entities: [${hexagonal ? "UserEntity" : ""}],
    directory: "./migrations",
    dialect: url.startsWith("mysql://")
      ? "mysql"
      : url.startsWith("postgres")
        ? "postgres"
        : "sqlite",
  },
});
`;
  },

  // ── package.json ──────────────────────────────────────────────────────────
  "package.json": ({ projectName, coreDependency }) => JSON.stringify({
    name: projectName,
    version: "0.0.1",
    private: true,
    type: "module",
    scripts: {
      dev: "bun run --watch main.ts",
      start: "bun run main.ts",
      test: "bun test",
      routes: "bun run inspect.ts routes",
      openapi: "bun run inspect.ts openapi",
      typecheck: "tsc --noEmit",
    },
    dependencies: {
      "stele-core": coreDependency ?? manifest.stele.coreRange,
    },
    devDependencies: {
      "@types/bun": "latest",
      typescript: "^5.9.3",
    },
  }, null, 2) + "\n",

  // ── tsconfig.json ─────────────────────────────────────────────────────────
  "tsconfig.json": () => JSON.stringify({
    compilerOptions: {
      target: "ESNext",
      module: "ESNext",
      moduleResolution: "bundler",
      strict: true,
      noImplicitOverride: true,
      resolveJsonModule: true,
      noEmit: true,
      exactOptionalPropertyTypes: true,
      noUncheckedIndexedAccess: true,
      lib: ["ESNext"],
      types: ["bun"],
      baseUrl: ".",
      paths: {
        "@app/*": ["src/*"],
      },
      skipLibCheck: true,
    },
    include: ["**/*.ts"],
    exclude: ["node_modules"],
  }, null, 2) + "\n",

  // ── bunfig.toml ───────────────────────────────────────────────────────────
  "bunfig.toml": () => `[test]
root = "."
`,

  // ── .gitignore ────────────────────────────────────────────────────────────
  "gitignore": () => `node_modules/
.stele/reports/
.stele/scheduler/
.stele/baselines/migrations/.cleanup/
.env
dist/
*.log
`,

  // ── .env.example ─────────────────────────────────────────────────────────
  "env.example": () => `# Stele configuration
HOST=127.0.0.1
PORT=4444
METRICS_PORT=0
LOG_LEVEL=info
NODE_ENV=development
`,

  // ── README.md ─────────────────────────────────────────────────────────────
  "README.md": ({ projectName, pkgManager, hexagonal }) => `# ${projectName}

Application Stele pour Bun 1.4.2 ou supérieur.

## Getting started${hexagonal?.beforeStart ? "\n\n" + hexagonal.beforeStart : ""}

\`\`\`bash
${pkgManager} run dev
\`\`\`

## Configuration

Copy \`.env.example\` to \`.env\` and adjust values.

## Structure

- main.ts — démarrage et gestion des signaux
- src/Application.ts — modules et configuration
- GET /health/live et GET /health/ready — état de l'application

Exécuter \`bun test\` pour tester l'application sans socket.
Lister les routes avec \`bun run routes\` et exporter le contrat avec \`bun run openapi > openapi.json\`.

## Générer un composant

Avec Stele Core 1.2 ou supérieur, lance \`bun run stele co Book --register --dry-run\` pour prévisualiser le contrôleur et sa route. Retire \`--dry-run\` pour appliquer les changements. Sans \`--register\`, seul le fichier du contrôleur est créé.

Le fichier \`stele.config.ts\` définit l’architecture, la persistance et le dossier des templates locaux. Lance \`bun run stele template list\` pour les lister et \`bun run stele template add controller\` pour personnaliser le modèle du projet.

Pour une ressource CRUD complète, prévisualise \`bun run stele res Product --fields "name:string,price:number,active:boolean" --register --dry-run\`. Retire \`--dry-run\` pour générer la ressource, ses tests et les migrations des pilotes sélectionnés dans \`drivers\`. Ajoute \`--no-migration\` pour ignorer les migrations ou \`--all-dialects\` pour cibler SQLite, PostgreSQL et MySQL ensemble. Relis et applique les migrations SQL et MongoDB avant la première écriture. La génération n’applique aucune migration.

Après une modification de \`ProductEntity.columns\` pour l’ORM ou de \`ProductFields\` pour SQL direct et MongoDB, prévisualise les migrations avec \`bun run stele migration:generate --all --dry-run\`. Retire \`--dry-run\` pour créer les fichiers hors ligne. Tu peux préciser un nom avec \`bun run stele migration:generate add_stock --all\`. Traite les changements signalés par \`review\` avant de les appliquer.

Liste les points en attente avec \`bun run stele migration:review --all\`. Complète les opérations aller et retour, puis lance \`bun run stele migration:review --interactive\`. Pour valider une version précise, utilise \`bun run stele migration:review 000003_update_products --approve\` en remplaçant le nom par celui affiché. Ajoute \`--item 1\` pour valider seulement le premier point. Par défaut, la validation reste hors ligne.

Teste le cycle aller, retour puis nouvelle application avec \`bun run stele migration:review --simulate\`. SQLite utilise un fichier temporaire. Les autres moteurs utilisent Docker par défaut. Pour imposer ce contrôle avant chaque validation, ajoute \`simulation: { required: true }\` à \`stele.config.ts\`.

Pour tester une modification avec des données existantes, configure une source dédiée en lecture seule via \`STELE_SAMPLE_SQLITE_URL\`, \`STELE_SAMPLE_POSTGRES_URL\`, \`STELE_SAMPLE_MYSQL_URL\` ou \`STELE_SAMPLE_MONGODB_URL\`. Lance \`bun run stele migration:review --simulate --sample 100\`. Stele pseudonymise les valeurs en mémoire et inclut les parents référencés. Ajoute \`--sample-from-app\` uniquement pour lire la base de l’application.

Génère un rapport avec \`bun run stele migration:review --simulate --report\`. Ouvre \`.stele/reports/migrations/latest/report.html\` ou consulte \`report.json\` dans le même dossier. Ajoute \`--sample 100\` pour inclure les règles appliquées par champ et \`--report-dir artifacts/migrations\` pour choisir un autre dossier.

Enregistre une référence avec \`bun run stele migration:review --simulate --report --update-baseline\`. Confirme les migrations proposées ou ajoute \`--yes\` pour automatiser la confirmation. Stele conserve les autres pilotes, moteurs et versions dans \`.stele/baselines/migrations/current.json\` et crée une copie horodatée dans \`history/\`.

Consulte l’historique hors connexion avec \`bun run stele migration:review --list-baselines\`. Ajoute \`--verbose\` pour voir les motifs et les cibles manquantes, \`--json\` pour la CI ou \`--simulate --report\` pour inclure la page sélectionnée dans les rapports HTML et JSON.

Prévisualise le nettoyage avec \`bun run stele migration:review --prune-baselines --dry-run\`. Par défaut, Stele conserve les 10 dernières archives par pilote, moteur et version, ainsi que celles de 90 jours ou moins. Un nettoyage ultérieur confirmé supprime définitivement les fichiers éligibles après 30 jours en corbeille. Configure ces limites avec \`simulation.comparison.retention\`.

Consulte la corbeille hors connexion avec \`bun run stele migration:review --list-baselines --trash --sort expires-at --verbose\`. Vérifie l’intégrité des archives et leur éligibilité à la purge, puis copie la commande de restauration d’une archive compatible.

Remets des archives dans l’historique sans changer la référence active avec \`bun run stele migration:review --restore-trash\`. Sélectionne une ou plusieurs entrées dans le menu, indique un identifiant ou prévisualise un lot avec \`--all-matching --dry-run\`.

Consulte les restaurations passées avec \`bun run stele migration:review --list-restorations --verbose\`. Ajoute \`--verify\` pour vérifier l’état actuel des archives ou \`--include-baseline-restores\` pour inclure les activations effectuées depuis la corbeille.

Prévisualise le nettoyage des journaux avec \`bun run stele migration:review --prune-restorations --dry-run\`. Règle leur conservation dans \`simulation.comparison.restorationRetention\`. Une première confirmation déplace les journaux éligibles dans \`restoration-trash/\`. Un nettoyage ultérieur confirmé peut les supprimer définitivement après 30 jours par défaut.

Consulte les journaux en corbeille avec \`bun run stele migration:review --list-restorations --trash --sort expires-at\`. Stele vérifie les reçus SHA-256 et affiche les motifs de protection. Ajoute \`--trashed-since 7d\` pour voir les mises en corbeille des sept derniers jours ou \`--verify\` pour contrôler aussi les archives restaurées.

Récupère un ou plusieurs journaux avec \`bun run stele migration:review --restore-restorations\`. Choisis-les dans le menu, passe un identifiant de journal ou prévisualise un lot avec \`--all-matching --dry-run\`. Stele conserve le contenu et la date d’origine de chaque journal et laisse les références et les archives intactes.

Prévisualise la purge des journaux avec \`bun run stele migration:review --empty-restorations-trash --dry-run\`. Ajoute \`--older-than 60d\` pour cibler les journaux en corbeille depuis plus de 60 jours. Retire \`--dry-run\` puis confirme pour supprimer définitivement les journaux éligibles et leurs reçus. Stele préserve les journaux hors corbeille et les archives restaurées.

Prévisualise la purge des archives de référence avec \`bun run stele migration:review --empty-trash --dry-run\`. Ajoute \`--older-than 60d\` pour cibler les archives en corbeille depuis plus de 60 jours. Retire \`--dry-run\` puis confirme pour supprimer définitivement les archives éligibles et leurs reçus.

Consulte les traces d’audit avec \`bun run stele migration:review --list-audits\`. Filtre par opération avec \`--audit-operation prune-restorations\` ou ajoute \`--trash\` pour consulter leur corbeille. Configure leur conservation dans \`simulation.comparison.auditRetention\`. Prévisualise le nettoyage avec \`--prune-audits --dry-run\`, la récupération avec \`--restore-audits --all-matching --dry-run\` ou la purge avec \`--empty-audits-trash --dry-run\`. Ces commandes préservent les références, les archives et les journaux de restauration.

Prévisualise le nettoyage des trois historiques avec \`bun run stele migration:cleanup --dry-run\` ou \`bun run stele migration:review --cleanup --dry-run\`. Une seule confirmation suffit. En CI, utilise \`--yes --json\` et ajoute \`--purge-expired\` uniquement pour autoriser la suppression définitive des fichiers expirés éligibles en corbeille. Pour nettoyer sans confirmation après un rapport de simulation réussi, règle \`simulation.comparison.autoCleanup\` sur \`{ afterReport: true, purgeExpired: false }\`. Ajoute \`--no-cleanup\` à la commande de rapport pour suspendre le nettoyage automatique une fois.

Après une interruption, relance la même commande de nettoyage avec les options d’origine. En CI, ajoute \`--idempotency-key api-4821\` dès la première tentative. Utilise une clé distincte et non sensible par tâche. Si la réponse se perd, la même clé permet de relire le résultat enregistré. Le planificateur attribue sa propre clé. Conserve le dossier privé \`.cleanup/\` à côté de \`history/\` sur un stockage persistant. Le projet exclut son chemin par défaut \`.stele/baselines/migrations/.cleanup/\` de Git.

La planification est désactivée par défaut. Pour l’activer, règle \`simulation.comparison.cleanupSchedule\` sur \`{ dailyAtUtc: "03:15" }\` ou \`{ everyMinutes: 60 }\` dans \`stele.config.ts\`. Consulte la prochaine échéance avec \`bun run stele migration:schedule --status --json\` et remplace \`--status\` par \`--dry-run\` pour prévisualiser le nettoyage. Lance \`bun run stele migration:schedule\` au premier plan ou enregistre le service \`CleanupScheduler\` de \`stele-core/scheduler\` dans ton application. La purge définitive exige \`purgeExpired: true\` dans \`cleanupSchedule\`. Pour le verrouillage local, conserve \`.stele/scheduler/\` sur un disque persistant, hors de Git.

Pour coordonner plusieurs serveurs, ajoute \`distributedLock: { namespace: "api-prod", backend: "postgres" }\` dans \`cleanupSchedule\` et définis \`STELE_SCHEDULER_URL\` dans l’environnement. Le mode par défaut \`"shared"\` suppose des fichiers communs. Pour des historiques distincts, ajoute \`scope: "per-server"\` dans \`distributedLock\` et définis un \`STELE_SCHEDULER_SERVER_ID\` stable par jeu de fichiers. Vérifie \`coordination\` avec \`migration:schedule --status --json\` sur chaque hôte.

Restaure une référence avec \`bun run stele migration:review --simulate --report --restore-baseline\`. Sélectionne une archive dans l’historique puis confirme. Pour automatiser la restauration, utilise \`--restore-baseline "$BASELINE_ID" --yes\` avec le nom de l’archive sans l’extension \`.json\`. Stele vérifie les migrations simulées et restaure leurs mesures en conservant les autres entrées.

Compare avec la référence active ou, à défaut, le rapport précédent via \`bun run stele migration:review --simulate --report --compare\`. Utilise \`--compare ./baseline/report.json\` pour une comparaison ponctuelle ou \`simulation.comparison.baseline\` pour définir le fichier à lire et à mettre à jour. Ajoute \`--strict\` pour bloquer la validation dès le premier avertissement.

Vérifie les versions avec \`bun run stele migration:status --all\`. Prévisualise les changements avec \`bun run stele migration:up --dry-run\`, puis lance \`bun run stele migration:up\` pour le pilote actif. Utilise \`--persistence\` pour cibler un autre pilote. Avant une annulation, sauvegarde les données, suspends les écritures et vérifie \`bun run stele migration:down --dry-run\`. La commande \`bun run stele migration:down --yes\` annule une seule version par défaut.
`,

  "main.ts": () => `import { Application } from "./src/Application";

export const application = new Application();

process.once("SIGTERM", application.shutdown.bind(application, "SIGTERM"));
process.once("SIGINT", application.shutdown.bind(application, "SIGINT"));

await application.listen();
`,

  "app-base.ts": () => applicationSource("base"),
  "app-module.ts": () => applicationSource("module"),
  "app-hexagonal.ts": () => applicationSource("hexagonal"),

  "inspect.ts": () => `import { Application } from "./src/Application";
import manifest from "./package.json";

const catalog = await new Application().inspect();
if (Bun.argv[2] === "routes") {
  console.table(catalog.routes);
} else {
  console.log(JSON.stringify(catalog.openApi({title: manifest.name, version: manifest.version}), null, 2));
}
`,

  "application.test.ts": ({ hexagonal }) => `import { expect, test } from "bun:test";
${hexagonal ? 'import { TestApplication as Application } from "./tests/TestApplication";' : 'import { ConfigService } from "stele-core";\nimport { Application } from "./src/Application";'}

test("application is ready", async () => {
  const app = new Application(${hexagonal ? "" : '{ config: new ConfigService({ PERSISTENCE_DRIVER: "memory" }) }'});
  await app.start();
  try {
    const response = await app.fetch(new Request("http://local/health/ready"));
    expect(response.status).toBe(200);
  } finally {
    await app.stop();
  }
});
`,

  "hello.module.ts": () => `import { Module } from "stele-core";
import { HelloRoutes } from "./hello.routes";

export class HelloModule extends Module {
  override readonly groups = [HelloRoutes];
}
`,
  "hello.routes.ts": () => `import { RouteGroup, type Router } from "stele-core";
import { HelloController } from "./hello.controller";

export class HelloRoutes extends RouteGroup {
  override readonly prefix = "/hello";

  register(router: Router): void {
    router.get("/:name?", HelloController, "greet");
  }
}
`,
  "hello.controller.ts": () => `import { Controller, type HttpContext } from "stele-core";
import { HelloService } from "./hello.service";

export class HelloController extends Controller {
  static readonly inject = [HelloService] as const;

  constructor(private readonly service: HelloService) {
    super();
  }

  greet(context: HttpContext<"/:name?">) {
    return { message: this.service.greet(context.params.name) };
  }
}
`,
  "hello.service.ts": () => `import { Service } from "stele-core";

export class HelloService extends Service {
  greet(name = "world"): string {
    return "Hello, " + name + "!";
  }
}
`,
};

function applicationSource(template: "base" | "module" | "hexagonal"): string {
  const imports = {
    base: "",
    module: 'import { HelloModule } from "./modules/hello/hello.module";\n',
    hexagonal: 'import { ConfigService, type ApplicationOptions, type Provider } from "stele-core";\nimport { providers } from "./bootstrap/providers";\nimport { UserRoutes } from "./infrastructure/http/UserRoutes";\n',
  };
  const registration = {
    base: "override readonly modules = [];",
    module: "override readonly modules = [HelloModule];",
    hexagonal: `override readonly groups = [UserRoutes];
  override readonly providers: readonly Provider[];

  constructor(options: ApplicationOptions = {}) {
    const config = options.config ?? new ConfigService();
    super({ ...options, config });
    this.providers = providers(config);
  }`,
  };
  return `import { Application as SteleApplication } from "stele-core";
${imports[template]}
export class Application extends SteleApplication {
  ${registration[template]}

  shutdown(signal: string): void {
    const operation = this.stop();
    void operation.catch((error: unknown) => {
      console.error("Shutdown failed", signal, error);
      process.exitCode = 1;
    });
  }
}
`;
}

export function renderTemplate(name: string, ctx: ProjectTemplate): string {
  const fn = templates[name];
  if (!fn) {
    throw new Error(`Template introuvable: "${name}"`);
  }
  return fn(ctx);
}
