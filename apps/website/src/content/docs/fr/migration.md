---
title: "Migrer une application Stele"
description: "Faites évoluer une application locale en 1.0.0 ou une version antérieure orientée objet."
---

## De la 1.0.1 à la version 1.1.0 candidate

Conservez la version installée du CLI. Dans le dépôt de la candidate, lancez `bun install --frozen-lockfile` puis `bun run release:local`. Installez l’archive `dist/1.1.0/stele-core-1.1.0.tgz` dans une copie de votre application. Vous pouvez ainsi tester la migration avant publication sur npm.

1. Conservez chaque liste de plusieurs services sous forme de tuple, par exemple `static readonly inject = [Clock, Directory] as const;`.
2. Lancez `bun run typecheck`. Pour chaque route en erreur, comparez les paramètres du constructeur et les services à la même position, y compris les dépendances imbriquées. Utilisez [Inject](../services/) pour contrôler les déclarations hors des routes.
3. Exercez les routes avec `bun test`. Vérifiez les gardes de module, les substitutions et les services de structure identique. Conservez le manifeste et le verrou précédents pour revenir en arrière.

Avec la candidate, comparez séparément la latence côté client et les métriques internes. Pour le JSON privé et les réponses vides, la mesure interne se termine à la remise à Bun. Le suivi des producteurs de flux reste explicite.

## Depuis la 1.0.0

Versionnez d’abord votre verrou de dépendances fonctionnel. Dans `package.json`, remplacez l’ancienne dépendance sous scope ou sur fichier par `"stele-core": "1.0.1"`. Utilisez `stele-core` pour les imports, réexports, alias et doublures de test. Toutes les classes publiques proviennent de cette racine. Actualisez le CLI séparément pour vos futurs projets.

```bash
bun install
bun run typecheck
bun test
bun install --frozen-lockfile
```

Contrôlez les changements du manifeste et du verrou. Vérifiez une requête métier et les deux sondes HTTP. En cas d’échec, restaurez ensemble le manifeste, les sources et le verrou avant de réinstaller avec le verrou figé.

## Depuis la 0.2

- Précisez `HOST` pour les services accessibles depuis l’extérieur de la boucle locale. Consultez le [guide de déploiement](../deployment/).
- Déplacez les propriétés fléchées des composants vers des méthodes du prototype. Sortez les acquisitions de ressources des constructeurs.
- Contrôlez les noms de routes, les paramètres répétés, les segments de navigation et la limite de 128 segments.
- Chaque validateur exige au moins un Standard Schema. Retirez les validateurs inutiles ou déclarez leurs schémas et indiquez si le corps est obligatoire.
- Pour [OpenAPI](../openapi/), reprenez `inspect.ts` et les scripts d’un projet neuf. Comparez les chemins exportés avant la mise en service.

## Depuis la 0.1

Remplacez d’abord le YAML et les fonctions de traitement par des classes `Application`, `Module`, `RouteGroup` et `Controller`. Remplacez les accès directs au conteneur par l’injection au constructeur. Retirez les imports de sous-chemins privés et utilisez `app.fetch` dans vos tests. [Votre première API](../first-api/) propose une cible minimale fonctionnelle.
