---
title: "Bien démarrer"
description: "Créez un projet Stele 1.2.0, envoyez une requête et vérifiez votre installation."
---

Stele est un framework HTTP pour **Bun et TypeScript**. Chaque route désigne une méthode de contrôleur. Les classes déclarent leurs dépendances et l’application en gère le cycle de vie. Parcourez les [exemples avec leurs résultats](../examples/) pour découvrir le framework avant de l’installer.

## Créer un projet

Installez [Bun](https://bun.sh/) 1.4.2 ou une version ultérieure. Exécutez ces commandes dans un répertoire où `demo` n’existe pas encore. Les options évitent les questions interactives.

```bash
bunx create-stele@1.3.0 demo --template module --package-manager bun --install
cd demo
bun run dev
```

Ce guide utilise [create-stele 1.3.0](https://www.npmjs.com/package/create-stele/v/1.3.0) et [stele-core 1.2.0](https://www.npmjs.com/package/stele-core/v/1.2.0) depuis npm. Les [modèles web](../view/) ajoutent [stele-view 1.0.1](https://www.npmjs.com/package/stele-view/v/1.0.1). Les modèles utilisent `stele-core@^1.0.1` par défaut et `stele-core@^1.1.1` avec [SQL, ORM ou MongoDB](../persistence/). La plage de versions de View est `stele-view@^1.0.0`. Versionnez `bun.lock` pour conserver les versions installées.

Pour démarrer avec des ports et des adaptateurs, consultez le [modèle hexagonal](../cli/#api-hexagonale). Il demande `stele-core@^1.2.0`, avec ou sans persistance.

## Envoyer une requête

Le serveur écoute par défaut sur `127.0.0.1:4444`. Interrogez-le dans un second terminal.

```bash
curl http://127.0.0.1:4444/hello/Stele
```

Vous devez recevoir `{"message":"Hello, Stele!"}`. Modifiez le nom dans l’URL puis la salutation dans `src/modules/hello/hello.service.ts`. Bun redémarre le serveur à l’enregistrement. Arrêtez-le avec Ctrl+C. Dans `demo`, lancez ensuite `bun run typecheck` et `bun test`.

## Partir d’un projet Bun existant

Exécutez `bun add --exact stele-core@1.2.0` et passez à [Votre première API](../first-api/). Importez les classes HTTP depuis `stele-core`.

## Résoudre les problèmes courants

- **Port occupé** — lancez `PORT=4500 bun run dev` et adaptez le port de l’URL.
- **404 sur /hello** — le modèle `base` contient uniquement les routes de santé. Essayez `/health/ready` ou choisissez `module`.
- **Commande introuvable** — relancez `bun install` dans le dossier généré et vérifiez `bun --version`.
