---
title: "Migrer une application Stele"
description: "Passez à Stele Core 1.1.1 et Stele View 1.0.1 et vérifiez l’injection par constructeur."
---

Pour un nouveau projet, ajoutez la [persistance](../persistence/) avec `--with`. Dans une application existante, installez uniquement les paquets nécessaires. Le générateur laisse les fichiers existants intacts.

## Passer de Core 1.0.1 ou 1.1.0 à 1.1.1

Versionnez `package.json` et `bun.lock`, puis lancez `bun add --exact stele-core@1.1.1`. Si le projet utilise déjà View, lancez aussi `bun add --exact stele-view@1.0.1`. Le générateur `bunx create-stele@1.2.0` sert aux nouveaux projets.

Depuis Core 1.1.0, les contrôles d’injection sont plus stricts. Si vous venez de la version 1.0.1, vérifiez les points suivants.

1. Conservez chaque liste de plusieurs services sous forme de tuple, par exemple `static readonly inject = [Clock, Directory] as const;`.
2. Lancez `bun run typecheck`. Pour chaque route en erreur, comparez les paramètres du constructeur et les services à la même position, y compris les dépendances imbriquées. Utilisez [Inject](../services/) pour contrôler les déclarations hors des routes.
3. Exercez les routes avec `bun test` pour une API ou `bun run test` pour un modèle web. Vérifiez les gardes de module, les substitutions et les services de structure identique. Conservez le manifeste et le verrou précédents pour revenir en arrière.

Comparez séparément la latence côté client et les métriques internes. Pour le JSON privé et les réponses vides, la mesure interne se termine à la remise à Bun. Le suivi des producteurs de flux reste explicite.

## Depuis la 1.0.0

Versionnez d’abord votre verrou de dépendances fonctionnel. Dans `package.json`, remplacez l’ancienne dépendance sous scope ou sur fichier par `"stele-core": "1.1.1"`. Utilisez `stele-core` pour les imports, réexports, alias et doublures de test. Toutes les classes publiques proviennent de cette racine. Actualisez le CLI séparément pour vos futurs projets.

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
