# Stele 1.0.1

Stele est un framework HTTP TypeScript pour Bun. Une application regroupe des classes. Une route désigne la méthode d’un contrôleur et Stele injecte les services par constructeur. Aucun décorateur à activer.

**Version 1.0.1** · [Getting started in English](docs/getting-started.md) · [Migration depuis la 0.2](docs/migration-1.0.md) · [Changements](CHANGELOG.md)

Le serveur écoute sur `127.0.0.1` par défaut. Les projets générés permettent de consulter leurs routes et d’exporter OpenAPI sans démarrer le serveur. Les archives locales et le pilote Docker sont vérifiés séparément de la publication et de l’adoption externe.

Pour deux applications complètes en POO stricte, voir [Atelier et Vigie](pilots/README.md) et le [rapport des essais](docs/pilotes-1.0.0.md). La commande `bun run pilots:prepare` produit leurs archives indépendantes. La commande `bun run pilots:verify` vérifie les installations, les scénarios HTTP et la reprise après incident avec Redis dans Docker. Pour mesurer les deux pilotes sous Docker, suivre le [guide OrbStack](pilots/README.md#benchmarks-locaux-avec-orbstack) et lancer `bun run benchmark:stress`. Les [essais de charge et d’endurance](docs/charge-pilotes-1.0.0.md) se rejouent avec `bun run pilots:load` et `bun run pilots:soak`.

## Installer depuis npm

Utiliser `bunx create-stele@1.0.1 demo --template module --package-manager bun` pour créer un projet ou `bun add stele-core@^1.0.1` pour installer le cœur seul.

## Stele View 1.0.0 · version candidate

[Stele View](packages/stele-view/README.md) regroupe Twig, Inertia et les Web Components dans un paquet facultatif. Pour essayer les quatre modèles de `create-stele` 1.1.0 avant publication, lancer `bun install --frozen-lockfile` puis `bun run view:verify --keep`. La commande affiche le dossier des applications indépendantes. Depuis `demo-twig` ou `demo-inertia-vue`, exécuter `bun start` et ouvrir [l’application locale](http://127.0.0.1:4444/). Arrêter le serveur avant de lancer un autre modèle sur ce port.

## Documentation et playground local

Le [site bilingue](apps/README.md) réunit les guides de Stele 1.0.1, la référence générée depuis le paquet publié et trois exemples en POO stricte. La CI compile et exécute le code proposé à la copie, puis compare les réponses aux résultats affichés. Depuis la racine, avec Bun 1.4.2 et Node.js 26, exécuter les commandes suivantes.

```bash
bun run site:install
bun run site:build
bun run site:preview
```

Ouvrir [le site français](http://127.0.0.1:4321/stele/fr/) ou [la documentation anglaise](http://127.0.0.1:4321/stele/). Cet aperçu reproduit le chemin de GitHub Pages.

Pour tester les requêtes HTTP en local, lancer `bun run playground` après `bun run site:install`, puis ouvrir [le playground](http://127.0.0.1:4545/fr/playground/).

## Essayer depuis ce dépôt

Utiliser Bun 1.4.2 ou supérieur. Ces commandes installent le cœur local, sans dépendre de la publication de Stele.

```bash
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

Dans un autre terminal, `curl http://127.0.0.1:4444/hello/Stele` renvoie `{"message":"Hello, Stele!"}`. Le modèle `module` contient les quatre classes dans `src/modules/hello/`. Le modèle `base` démarre avec les routes de santé et un test en mémoire.

## Exemple complet

Dans un projet qui dépend de `stele-core`, placer ce code dans un fichier TypeScript et le lancer avec Bun. Un appel à `GET /users/42` renvoie `{"id":"42"}`.

```ts
import {
  Application, Controller, HttpContext, Module, RouteGroup, Router, Service,
} from "stele-core";

class UserService extends Service {
  find(id: string) {
    return { id };
  }
}

class UserController extends Controller {
  static readonly inject = [UserService] as const;

  constructor(private readonly users: UserService) {
    super();
  }

  findById(context: HttpContext<"/:id">) {
    return this.users.find(context.params.id);
  }
}

class UserRoutes extends RouteGroup {
  override readonly prefix = "/users";

  register(router: Router) {
    router.get("/:id", UserController, "findById");
  }
}

class UserModule extends Module {
  override readonly groups = [UserRoutes];
}

class App extends Application {
  override readonly modules = [UserModule];
}

const app = new App();
await app.listen();
```

Pour le cycle de vie complet avec SIGINT et SIGTERM, reprendre le point d’entrée généré par le CLI. La qualification de production et la publication au registre restent distinctes des vérifications locales.

- [Guide du cœur](packages/core/README.md) — serveur, routes, CORS, quotas, métriques et cycle de vie.
- [CLI create-stele](packages/create-stele/README.md) — génération des applications.
- [Vérifications et historique](docs/verification.md) — campagnes, limites et résultats.
- [Suivi du projet](docs/suivi.md) et [audit de décembre](docs/audit-stele-2026-12-17.md).

## Préparer les artefacts

Depuis la racine, `bun run release:local` contrôle les dépendances, les tests et les archives, puis dépose le cœur, le CLI, un exemple Docker, la mesure de charge et `SHA256SUMS` dans `dist/<version-du-cœur>/`. Les [workflows GitHub Actions](docs/publication.md) gèrent séparément les tags et les validations npm de `stele-core` et de `create-stele`. Pour l’essai de déploiement, consulter le [protocole](docs/qualification-1.0.md). Le [guide de contribution](CONTRIBUTING.md) et la [politique de sécurité](SECURITY.md) précisent les contrôles avant diffusion.

## Développement

Créer les branches de travail depuis `develop` et envoyer les pull requests vers `develop`. La [procédure de livraison](docs/publication.md) réserve la fusion vers `main` au propriétaire et sépare les releases GitHub de la publication npm.

| Commande depuis la racine | Ce qu'elle vérifie |
|---|---|
| `bun run test:app` | Tests applicatifs sans les suites des scripts du cœur |
| `bun run test:tooling` | Tests des outils de qualification du cœur |
| `bun run test` | Ensemble des tests portables |
| `bun run typecheck` | TypeScript des deux packages |
| `bun run build` | Création et vérification des archives temporaires, installation, CLI et HTTP réels |
| `bun run verify` | Typage, lint des fichiers distribués du cœur, tests et build |
| `bun run bench:router` | Mesure locale du routage en mémoire |

Le build distribue les sources TypeScript et supprime ses archives temporaires en fin de vérification. Il demande un accès au registre des dépendances et aux ports locaux éphémères.

## Licence

MIT. Voir les licences du [cœur](packages/core/LICENSE) et du [CLI](packages/create-stele/LICENSE).
