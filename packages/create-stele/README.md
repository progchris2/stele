# create-stele 1.0.0

Le CLI génère des applications TypeScript orientées objet. Bun 1.4.2 ou supérieur exécute le CLI et l’application, y compris quand npm ou pnpm installe les dépendances.

Les options `--version` et `--help` fonctionnent sans interaction. Après génération, `bun run routes` liste les routes et `bun run openapi > openapi.json` écrit le contrat à partir des classes. Ces commandes n’ouvrent aucun port.

## Depuis la racine du dépôt

```sh
bun install --frozen-lockfile
bun run packages/create-stele/bin/create-stele.ts demo --template module --package-manager bun --no-install
cd demo
bun pm pkg set "dependencies.@stele/core=file:../packages/core"
bun install
bun run typecheck
bun test
bun run routes
bun run openapi > openapi.json
HOST=127.0.0.1 bun run main.ts
```

Les projets ciblent `@stele/core` en version `^1.0.0`. La commande `bun pm pkg set` utilise le cœur local avant publication.

| Option | Effet |
|---|---|
| `--template base` | Sous-classe d’`Application`, gestion des signaux, routes de santé et test en mémoire |
| `--template module` | Ajoute `HelloModule`, `HelloRoutes`, `HelloController` et `HelloService` avec injection par constructeur |
| `--package-manager bun\|npm\|pnpm` | Choisit le gestionnaire de paquets |
| `--install` ou `--no-install` | Lance l’installation ou laisse les fichiers prêts à installer |

Sans options complètes, le CLI pose les questions restantes. Il refuse une cible existante. Si l’installation échoue, les fichiers générés sont conservés.

Le modèle `module` répond sur `GET /hello` et `GET /hello/Stele`. Les deux modèles exposent `GET /health/live` et `GET /health/ready`. La commande `bun test` utilise la classe d’application sans ouvrir de port.

## Vérification des archives

Exécuter `bun run packages/create-stele/scripts/verify-scaffold.ts --packed-cli` à la racine du dépôt. Le script installe le CLI et le cœur empaquetés dans des répertoires temporaires. Il vérifie le typage, les applications, les signaux et l’exemple de déploiement sur l’interface locale. Les installations depuis le registre public avec npm et pnpm restent à qualifier.

Licence MIT.
