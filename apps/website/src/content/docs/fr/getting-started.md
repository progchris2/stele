---
title: "Bien démarrer"
description: "Créez un projet Stele 1.0.1, envoyez une requête et vérifiez votre installation."
---

Stele est un framework HTTP pour **Bun et TypeScript**. Chaque route désigne une méthode de contrôleur. Les classes déclarent leurs dépendances et l’application en gère le cycle de vie. Parcourez les [exemples avec leurs résultats](../examples/) pour découvrir le framework avant de l’installer.

## Créer un projet

Installez [Bun](https://bun.sh/) 1.4.2 ou une version ultérieure. Exécutez ces commandes dans un répertoire où `demo` n’existe pas encore. Les options évitent les questions interactives.

```bash
bun --version
bunx create-stele@1.0.1 demo --template module --package-manager bun --install
cd demo
bun run typecheck
bun test
```

Le manifeste généré accepte les versions compatibles avec `stele-core@^1.0.1`. Pour reproduire cette édition à l’identique, lancez `bun add --exact stele-core@1.0.1` et versionnez `bun.lock`.

## Envoyer une requête

Lancez `bun run dev`. Dans un second terminal, interrogez la route d’exemple.

```bash
curl http://127.0.0.1:4444/hello/Stele
```

Vous devez recevoir `{"message":"Hello, Stele!"}`. Modifiez le nom dans l’URL puis la salutation dans `src/modules/hello/hello.service.ts`. Bun redémarre le serveur à l’enregistrement. Arrêtez-le avec Ctrl+C.

## Partir d’un projet Bun existant

Exécutez `bun add --exact stele-core@1.0.1` et passez à [Votre première API](../first-api/). Toutes les classes publiques sont exportées à la racine du paquet.

## Résoudre les problèmes courants

- **Port occupé** — lancez `PORT=4500 bun run dev` et adaptez le port de l’URL.
- **404 sur /hello** — le modèle `base` contient uniquement les routes de santé. Essayez `/health/ready` ou choisissez `module`.
- **Commande introuvable** — relancez `bun install` dans le dossier généré et vérifiez `bun --version`.
