---
title: "Migrer une application Stele"
description: "Passez à Stele Core 1.2.0 et vérifiez les dépendances, les requêtes HTTP et la commande stele."
---

Pour un nouveau projet, ajoutez la [persistance](../persistence/) avec `--with`. Dans une application existante, installez uniquement les paquets nécessaires. Le générateur laisse les fichiers existants intacts.

## Passer de Core 1.1.1 à 1.2.0

Conservez le code, `package.json` et `bun.lock` de la version actuelle pour pouvoir revenir en arrière. À la racine du projet, installez [stele-core 1.2.0](https://www.npmjs.com/package/stele-core/v/1.2.0) et examinez les changements du fichier de verrouillage.

```bash
bun add --exact stele-core@1.2.0
bun run typecheck
bun test
bun run stele --help
```

Pour un modèle web, lancez `bun run test` à la place de `bun test`. Vérifiez une route métier, les sondes de santé et le contrat [OpenAPI](../openapi/). Validez le nouveau verrouillage avec `bun install --frozen-lockfile`. La commande `stele` est incluse. Le générateur `create-stele` sert aux nouveaux projets.

Pour accepter plus de 16 Kio sur une route, ajustez à la fois `transport.maxRequestBodyBytes` et `maxBodyBytes`. Vérifiez la taille autorisée et le refus au-delà de cette limite. La [configuration](../configuration/) décrit aussi la lecture en flux.

Avant la planification distribuée, renommez toute table applicative `stele_cleanup_schedule` après sauvegarde. Relisez la migration proposée. Le changement de version de l’application ne restaure aucune donnée.

## Providers dans Core 1.2.0

Les classes `Service`, `static inject` et `ServiceOverride` restent compatibles. Si votre application possède déjà un champ personnalisé `providers`, renommez-le avant la mise à jour. Pour migrer progressivement, déclarez les dépendances d’un cas d’utilisation dans [Application.providers](../services/) puis injectez sa classe dans le contrôleur. Vérifiez les types et appelez `app.inspect()` pour contrôler les déclarations.

Le singleton reste la durée de vie par défaut. Injecter `HttpContext` ou une dépendance de portée `request` rend automatiquement ses consommateurs propres à la requête. Utilisez `ctx.track` pour les producteurs de flux asynchrones.

### Générer des composants dans un projet existant

Core 1.2.0 fournit [la commande stele](../cli/). Depuis la racine du projet, lancez `bun run stele co Book --dry-run`. Sans `stele.config.ts`, le CLI cherche `src/Application.ts`, puis reconnaît l’architecture hexagonale grâce à `src/bootstrap/providers.ts` ou modulaire grâce à `src/modules`. Sinon, il utilise le modèle de base. Déclarez explicitement la persistance pour générer un dépôt autre qu’en mémoire. Pour utiliser `--register`, installez TypeScript dans le projet et vérifiez les changements proposés avant d’écrire.

Pour [générer des ressources](../cli/), renseignez les pilotes choisis dans `drivers` de `stele.config.ts`, par exemple `["orm", "database", "mongodb"]`. Dans un ancien projet, la dépendance SQL peut provenir de l’ORM seul. Ajoutez explicitement `database` pour demander les deux adaptateurs. Le getter protégé `Application.providerConfig` transmet la configuration aux providers générés. Renommez un éventuel membre personnalisé de même nom avant la mise à jour.

## Depuis Core 1.0.1 ou 1.1.0

Suivez les étapes ci-dessus. Si vous utilisez View, exécutez aussi `bun add --exact stele-view@1.0.1`.

Depuis Core 1.1.0, les contrôles d’injection sont plus stricts. Si vous venez de la version 1.0.1, vérifiez les points suivants.

1. Conservez chaque liste de plusieurs services sous forme de tuple, par exemple `static readonly inject = [Clock, Directory] as const;`.
2. Lancez `bun run typecheck`. Pour chaque route en erreur, comparez les paramètres du constructeur et les services à la même position, y compris les dépendances imbriquées. Utilisez [Inject](../services/) pour contrôler les déclarations hors des routes.
3. Exercez les routes avec `bun test` pour une API ou `bun run test` pour un modèle web. Vérifiez les gardes de module, les substitutions et les services de structure identique. Conservez le manifeste et le verrou précédents pour revenir en arrière.

Comparez séparément la latence côté client et les métriques internes. Pour le JSON privé et les réponses vides, la mesure interne se termine à la remise à Bun. Le suivi des producteurs de flux reste explicite.

## Depuis la 1.0.0

Versionnez d’abord votre verrou de dépendances fonctionnel. Dans `package.json`, remplacez l’ancienne dépendance sous scope ou sur fichier par `"stele-core": "1.2.0"`. Utilisez `stele-core` pour les imports, réexports, alias et doublures de test. Pour les outils, importez `defineConfig` depuis `stele-core/cli` et `CleanupScheduler` depuis `stele-core/scheduler`.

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
