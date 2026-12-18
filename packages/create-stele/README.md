# create-stele 1.1.0

Le CLI génère des applications TypeScript orientées objet. Bun 1.4.2 ou supérieur exécute le CLI et l’application, y compris quand npm ou pnpm installe les dépendances.

Les options `--version` et `--help` fonctionnent sans interaction. Après génération, `bun run routes` liste les routes et `bun run openapi > openapi.json` écrit le contrat à partir des classes. Ces commandes n’ouvrent aucun port.

## Depuis la racine du dépôt

```sh
bun install --frozen-lockfile
bun run packages/create-stele/bin/create-stele.ts demo --template module --package-manager bun --no-install
cd demo
bun pm pkg set "dependencies.stele-core=file:../packages/core"
bun install
bun run typecheck
bun test
bun run routes
bun run openapi > openapi.json
HOST=127.0.0.1 bun run main.ts
```

Les projets ciblent `stele-core` en version `^1.0.1`. La commande `bun pm pkg set` utilise le cœur local avant publication.

| Option | Effet |
|---|---|
| `--template base` | Sous-classe d’`Application`, gestion des signaux, routes de santé et test en mémoire |
| `--template module` | Ajoute `HelloModule`, `HelloRoutes`, `HelloController` et `HelloService` avec injection par constructeur |
| `--template twig` | Carnet en HTML avec héritage Twig et compteur Web Component |
| `--template inertia-vue` | Agenda Inertia et Vue 3 |
| `--template inertia-react` | Agenda Inertia et React 19 |
| `--template inertia-svelte` | Agenda Inertia et Svelte 5 |
| `--package-manager bun\|npm\|pnpm` | Choisit le gestionnaire de paquets |
| `--install` ou `--no-install` | Lance l’installation ou laisse les fichiers prêts à installer |

Sans options complètes, le CLI pose les questions restantes. Il refuse une cible existante. Si l’installation échoue, les fichiers générés sont conservés.

Le modèle `module` répond sur `GET /hello` et `GET /hello/Stele`. Tous les modèles exposent `GET /health/live` et `GET /health/ready`. La commande `bun test` utilise la classe d’application sans ouvrir de port.

## Web

Ces quatre modèles ajoutent `stele-view@^1.0.0`. Exécuter `bun run dev` puis ouvrir `http://127.0.0.1:4444/`. Pour reconstruire le client à chaque modification, lancer `bun run dev:assets` dans un second terminal. Utiliser `bun run test` pour construire les ressources avant les tests. Avant publication, utiliser `bun run view:verify --keep` à la racine du dépôt pour installer les archives locales dans quatre projets indépendants.

Pour la production, configurer `APP_ORIGIN` avec l’origine HTTPS, lancer `bun run build` puis `bun start`. Le stockage de session des exemples est local au processus. Voir [Stele View](https://github.com/progchris2/stele/tree/develop/packages/stele-view) pour la persistance et les limites.

## Vérification des archives

Exécuter `bun run packages/create-stele/scripts/verify-scaffold.ts --packed-cli` à la racine du dépôt. Le script installe le CLI et le cœur empaquetés dans des répertoires temporaires. Il vérifie le typage, les applications, les signaux et l’exemple de déploiement sur l’interface locale. Les installations depuis le registre public avec npm et pnpm restent à qualifier.

Licence MIT.
