# Passer de Stele 0.1.0 à 0.2.0

La 0.2.0 introduit une rupture d’API. Le cœur et le générateur ciblent Bun 1.4.2 ou supérieur. Depuis le dépôt, suivre le [démarrage local](../README.md) pour créer une application témoin. La mise à jour du générateur laisse les projets existants intacts.

## Correspondance des API

| Dans un projet 0.1 | Migration en 0.2 |
|---|---|
| `Kernel`, `Server` et fabriques de serveur | Étendre `Application`, instancier la sous-classe et appeler `listen()` |
| Fichier YAML, `handlerKey`, `defineRoute` et fonctions libres | Déclarer les méthodes d’un `Controller`, puis les référencer depuis `RouteGroup.register` |
| Assemblage de registres de handlers | Étendre `Module` et renseigner `groups`. Déclarer les classes de modules dans `Application.modules` |
| Fabriques de dépendances, conteneur public et résolution par chaîne | Étendre `Service`, déclarer `static readonly inject` et recevoir les instances par constructeur |
| Cycle de vie des ressources | Redéfinir `Service.start()` et `Service.stop()`. Déclarer les services sans consommateur dans `services` |
| Paramètres `request` et `context` séparés | Utiliser `HttpContext<"/:id">` avec `context.request`, `params`, `query`, `requestId` et `state` |
| Middleware fonctionnel et appel de `next()` | Étendre `Middleware`, implémenter `handle(context, next)` et appeler `next.run()` |
| Autorisation inline | Étendre `Guard` et implémenter `allows(context)` |
| `withValidation` | Étendre `Validator`, déclarer `schemas` puis passer la classe dans l’option `validator` de la route |
| `HealthModule` et fonctions de vérification | Santé intégrée, classes `Probe` avec `check()` retournant un booléen et propriété `probes` |
| `createTestApplication` ou `withTestApplication` | Instancier l’application, appeler `start()` puis `fetch(request)` et `stop()` dans un bloc `finally` |
| Imports depuis les anciens sous-chemins `/testing`, `/kernel`, `/server` ou équivalents | Importer les classes et les types depuis `stele-core` |

## Migrer une route

Pour l’ancien couple `GET /users/:id` et `handlerKey: users.show`, reprendre les classes de l’[exemple complet](../README.md#exemple-complet). Le groupe porte le préfixe `/users`. Dans `register`, écrire `router.get("/:id", UserController, "findById")`. Dans le contrôleur, typer l’argument de `findById` avec `HttpContext<"/:id">`. Le nom de la méthode est vérifié à la compilation et au démarrage.

Pour conserver un code HTTP autre que 200 ou des en-têtes spécifiques, renvoyer une `Response` explicite. Pour une erreur métier, lever une `HttpException`. Vérifier les attentes des clients sur les erreurs 404 et 405 et leur contenu Problem Details.

## Vérifier la migration

1. Mettre à jour la dépendance du projet vers l’archive locale 0.2.0 et retirer les imports des anciens sous-chemins.
2. Exécuter le typage strict, puis les tests en mémoire. Une méthode déclarée comme champ fléché peut satisfaire le typage TypeScript mais sera refusée lors de l’enregistrement.
3. Vérifier les contrôles d’accès sur chaque route. Les middlewares et gardes déclarés sur l’application s’appliquent aux routes métier. Les sondes intégrées disposent de leur propre traitement.
4. Lancer le serveur, tester les quotas et envoyer un signal d’arrêt au processus. L’exemple généré montre comment relier SIGINT et SIGTERM à la méthode d’arrêt.

La contrainte objet s’applique aux composants enregistrés auprès de Stele. Elle ne modifie ni le langage TypeScript ni les API externes de Bun. Les composants peuvent utiliser des fonctions utilitaires en interne. Les options de configuration et les schémas de validation restent des données.

Le [guide du cœur](../packages/core/README.md) précise les options, l’ordre d’exécution et les limites des tests en mémoire.
