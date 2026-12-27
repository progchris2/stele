---
title: "Notes de version"
description: "Versions de Stele Core, View, Database, ORM, MongoDB et create-stele."
---

## 27 décembre 2026 · create-stele 1.3.0

[create-stele 1.3.0](https://www.npmjs.com/package/create-stele/v/1.3.0) ajoute le [modèle hexagonal](../cli/#api-hexagonale). Créez et retrouvez des utilisateurs avec un dépôt en mémoire, SQL, ORM ou MongoDB. Le générateur écrit `stele.config.ts` dans chaque nouveau projet et exclut de Git l’état local du planificateur et les fichiers privés de reprise. Les projets existants restent inchangés.

## 27 décembre 2026 · Stele Core 1.2.0

[stele-core 1.2.0](https://www.npmjs.com/package/stele-core/v/1.2.0) est disponible sur npm. Pour mettre à jour un projet existant, suivez le [guide de migration](../migration/). Les archives et leurs empreintes sont disponibles sous le tag [core-v1.2.0](https://github.com/progchris2/stele/releases/tag/core-v1.2.0).

- **HTTP** — Fixez la [taille maximale des requêtes](../configuration/) par route et lisez un flux avec `ctx.streamBody()`. Les gros POST JSON utilisent moins de copies en mémoire. La validation UTF-8 stricte et les limites de taille restent actives.
- **Injection** — Utilisez [`Token`, `bind`, `factory` et `value`](../services/) pour fournir une classe ou une valeur. Choisissez une instance partagée, une par requête ou une par injection.
- **Contrat HTTP** — Déclarez les schémas de réponse et les mécanismes de sécurité dans [OpenAPI](../openapi/). Vous pouvez aussi régler CORS et personnaliser le format des erreurs.
- **Outils** — La [commande `stele`](../cli/) est fournie avec Core. Elle génère des composants et des ressources, simule les migrations et planifie le nettoyage. Core installe [@progchris/stele-cli 0.1.0](https://www.npmjs.com/package/@progchris/stele-cli/v/0.1.0), qui utilise [stele-migrations 0.1.0](https://www.npmjs.com/package/stele-migrations/v/0.1.0) et [stele-scheduler 0.1.0](https://www.npmjs.com/package/stele-scheduler/v/0.1.0).

## 19 décembre 2026 · Persistance

[create-stele 1.2.0](https://www.npmjs.com/package/create-stele/v/1.2.0) ajoute une sélection facultative de paquets et l’option `--with`. Choisissez entre [stele-database 0.1.0](https://www.npmjs.com/package/stele-database/v/0.1.0), [stele-orm 0.1.0](https://www.npmjs.com/package/stele-orm/v/0.1.0) et [stele-mongodb 0.1.0](https://www.npmjs.com/package/stele-mongodb/v/0.1.0). Le [guide de persistance](../persistence/) explique comment associer SQL et MongoDB. View devient disponible en option sur les modèles API.

## 18 décembre 2026 · Correctifs de publication

[stele-core 1.1.1](https://www.npmjs.com/package/stele-core/v/1.1.1), [stele-view 1.0.1](https://www.npmjs.com/package/stele-view/v/1.0.1) et [create-stele 1.1.1](https://www.npmjs.com/package/create-stele/v/1.1.1) sont disponibles sur npm. GitHub Actions soumet chaque paquet via OIDC. Un responsable approuve chaque version sur npm avec la double authentification. Les API, les modèles et les plages de dépendances restent identiques aux versions précédentes.

## Stele Core 1.1.0

Les [contrôles d’injection](../services/) refusent les tuples de dépendances incompatibles à l’enregistrement d’une route. Le nouveau type `Inject` vérifie aussi les déclarations isolées. Ajoutez `as const` aux listes de plusieurs services avant la mise à jour. Consultez la [migration](../migration/).

Le [comparatif HTTP](../benchmarks/) mesure les performances de Core 1.1.0 avant et après optimisation. [Atlas](../examples/#atlas) montre comment isoler les rapports JSON de deux hôtels et quand paginer une liste. Consultez la [politique de versions et les limites](../limits/).

## Stele View 1.0.0 et create-stele 1.1.0

Les [modèles web](../view/) ajoutent un carnet Twig et des agendas Inertia pour Vue, React et Svelte. Ils utilisent le paquet facultatif `stele-view`.

## 1.0.1 · Paquets publics npm

- [stele-core 1.0.1](https://github.com/progchris2/stele/releases/tag/core-v1.0.1) adopte le nom npm sans scope. Actualisez la dépendance et les imports. Le contrat des classes reste identique.
- [create-stele 1.0.1](https://github.com/progchris2/stele/releases/tag/create-stele-v1.0.1) génère les deux modèles avec `stele-core@^1.0.1`. Les projets déjà générés conservent leurs fichiers.

## 1.0.0 · Première API stable

Ajout de l’inspection des routes, de l’export OpenAPI 3.1.1, des corps obligatoires explicites, de l’arrêt coopératif et de la configuration injectable. Le serveur écoute par défaut sur l’interface locale. Le premier CLI visait la dépendance sous scope.

## 0.2.0 · Composants orientés objet

Introduction de l’injection par constructeur, des actions de contrôleurs, des groupes de routes, des middlewares, gardes, validateurs et tests en mémoire. Suppression des points d’entrée publics liés au YAML, aux fonctions libres et au conteneur.

[Historique complet du dépôt](https://github.com/progchris2/stele/blob/develop/CHANGELOG.md)
