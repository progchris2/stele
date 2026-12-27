import { readFile } from "node:fs/promises";
import type { Extension } from "./extensions";

const adapters = {
  orm: ["OrmUserRepository", "UserEntities"],
  database: ["SqlUserRepository", "UserDatabase"],
  mongodb: ["MongoUserRepository", "UserMongo"],
} as const;
type Driver = keyof typeof adapters;
const persistence = "src/infrastructure/persistence/";

export function hexagonalOptions(requested: readonly Extension[]) {
  // The ORM's implicit dependency on Database does not select a second adapter.
  const drivers = (Object.keys(adapters) as Driver[]).filter((key) =>
    requested.includes(key),
  );
  const beforeStart =
    drivers[0] === "mongodb"
      ? "Configure MONGODB_URL dans .env avec le nom de la base avant le démarrage."
      : "";
  return { drivers, beforeStart };
}

function bindings(drivers: Driver[]) {
  const imports = [
    'import { bind, type ConfigService } from "stele-core";',
    'import { USER_REPOSITORY } from "./tokens";',
    'import { InMemoryUserRepository } from "../infrastructure/persistence/InMemoryUserRepository";',
  ];
  const cases: string[] = [];
  for (const driver of drivers) {
    const [repository, dependency] = adapters[driver];
    const names =
      driver === "database" ? repository : repository + ", " + dependency;
    imports.push(
      `import { ${names} } from "../infrastructure/persistence/${repository}";`,
    );
    if (driver === "database")
      imports.push(
        'import { UserDatabase } from "../infrastructure/persistence/UserDatabase";',
      );
    cases.push(`    case "${driver}":
      return bind(USER_REPOSITORY, ${repository}, [${dependency}]).singleton();`);
  }
  return `${imports.join("\n")}

export const drivers: readonly string[] = ${JSON.stringify(drivers)};

export function userRepository(config: ConfigService) {
  const driver = config.get("PERSISTENCE_DRIVER", "${drivers[0] ?? "memory"}");
  switch (driver) {
${cases.join("\n")}
    case "memory":
      return bind(USER_REPOSITORY, InMemoryUserRepository).singleton();
    default:
      throw new Error("Expected PERSISTENCE_DRIVER to be ${[...drivers, "memory"].join(", ")}");
  }
}
`;
}

export async function addHexagonal(
  files: Record<string, string>,
  drivers: Driver[],
) {
  const root = new URL("../templates/hexagonal/", import.meta.url);
  async function copy(source: string, target = source.replace(/\.txt$/, "")) {
    files[target] = await readFile(new URL(source, root), "utf8");
  }
  for (const path of [
    "src/domain/entities/User.ts",
    "src/domain/ports/UserRepository.ts",
    "src/domain/ports/IdGenerator.ts",
    "src/application/use-cases/CreateUser.ts",
    "src/application/use-cases/GetUser.ts",
    persistence + "InMemoryUserRepository.ts",
    "src/infrastructure/UuidGenerator.ts",
    "src/infrastructure/http/CreateUserInput.ts",
    "src/infrastructure/http/UserController.ts",
    "src/infrastructure/http/UserRoutes.ts",
    "src/bootstrap/tokens.ts",
    "src/bootstrap/providers.ts",
    "tests/TestApplication.ts",
    "tests/users.test.ts.txt",
    "tests/http.test.ts.txt",
  ])
    await copy(path);

  files["src/bootstrap/persistence.ts"] = bindings(drivers);
  files["README.md"] += await readFile(new URL("users.md", root), "utf8");
  if (!drivers.length) {
    files["README.md"] +=
      "\nLes utilisateurs en mémoire disparaissent au redémarrage.\n";
    return;
  }
  for (const driver of drivers)
    await copy(persistence + adapters[driver][0] + ".ts");
  await copy("tests/persistence.test.ts.txt");
  files[".env.example"] += "PERSISTENCE_DRIVER=" + drivers[0] + "\n";
  files["README.md"] += `
## Persistance

Le pilote par défaut est \`${drivers[0]}\`. Dans \`.env\`, choisis \`PERSISTENCE_DRIVER\` parmi ${drivers.map((key) => "\`" + key + "\`").join(", ")}. Seul le pilote choisi se connecte. Le mode explicite \`memory\` sert aux tests HTTP. Un pilote inconnu bloque le démarrage.

Utilise une base vide dédiée à cette application. Les tests de persistance écrivent des utilisateurs dans les bases de test indiquées. Garde les identifiants hors du dépôt.
`;
  const orm = drivers.includes("orm");
  if (orm || drivers.includes("database")) {
    await copy(persistence + "UserDatabase.ts");
    await copy(persistence + "usernameConflict.ts");
    await copy(
      persistence + (orm ? "migrate-orm.ts" : "migrate-sql.ts"),
      persistence + "migrate.ts",
    );
    files["README.md"] +=
      "\nDatabaseService utilise SQLite dans `./app.sqlite` par défaut. Pour PostgreSQL ou MySQL, configure `DATABASE_URL`. Les tests SQL utilisent un fichier temporaire sauf si tu définis `STELE_TEST_DATABASE_URL`.\n";
    if (orm) {
      await copy(persistence + "entities/UserEntity.ts");
      await copy("stele-orm.config.ts");
      for (const dialect of ["sqlite", "mysql", "postgres"])
        for (const file of ["up.sql", "down.sql", "schema.json"])
          await copy(`migrations/${dialect}/000001_users/${file}`);
      files["README.md"] +=
        "\nLe premier démarrage SQL applique la migration initiale de `stele-orm.config.ts`. Pour les versions suivantes, définis `DATABASE_URL` dans `.env`, lance `bun run stele migration:generate changement --persistence orm`, relis le SQL puis lance `bun run stele migration:up --persistence orm`. Vérifie avec `bun run stele migration:status --persistence orm`.\n";
    } else {
      await copy("migrations/001_users.sql");
      files["README.md"] +=
        "\nLe démarrage applique le script idempotent `migrations/001_users.sql`.\n";
    }
  }
  if (drivers.includes("mongodb")) {
    files["README.md"] +=
      "\nPour MongoDB, configure `MONGODB_URL` dans `.env` avec le nom de la base avant de démarrer. MongoService crée un index unique sur `users.username`. Pour lancer le test MongoDB, définis `STELE_TEST_MONGODB_URL` vers une base jetable puis lance `bun test tests/persistence.test.ts`.\n";
  }
}
