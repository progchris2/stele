---
title: "Référence du CLI"
description: "Générez une application minimale ou un module complet avec create-stele 1.0.1."
---

Lancez `bunx create-stele@1.0.1` pour répondre aux questions interactives. Pour automatiser la création, indiquez le nom du projet et les trois choix.

```bash
bunx create-stele@1.0.1 inventory --template base --package-manager bun --no-install
cd inventory
bun install
```

## Options

| Argument | Effet |
| --- | --- |
| `project` | Nouveau dossier de 1 à 64 caractères, lettres minuscules, chiffres et tirets internes |
| `--template base` | Application, sondes HTTP, gestion des signaux et tests |
| `--template module` | Ajoute HelloModule, routes, contrôleur et service |
| `--package-manager` | Sélectionne `bun`, `npm` ou `pnpm` pour installer les dépendances |
| `--install` / `--no-install` | Installe immédiatement ou génère uniquement les fichiers |
| `--help` / `-h` | Affiche l’aide sans créer de dossier |
| `--version` / `-v` | Affiche la version du générateur |

Utilisez les deux dernières options seules. Bun exécute le CLI et l’application quel que soit le gestionnaire choisi. Le CLI refuse les dossiers existants. Si l’installation échoue, conservez les fichiers, vérifiez l’accès au registre et relancez l’installation dans le projet.

## Projet généré

Le point d’entrée `main.ts` démarre `src/Application.ts` et gère l’arrêt. Le modèle module ajoute `src/modules/hello/`. Les commandes d’inspection utilisent `inspect.ts`.

```bash
bun run typecheck
bun test
bun run routes
bun run openapi > openapi.json
bun run dev
```

Le générateur et le cœur ont des versions indépendantes. La mise à jour du générateur laisse les applications existantes intactes. Pour les faire évoluer, suivez le [guide de migration](../migration/).

## Modèles web de la version candidate 1.1.0

Depuis une copie du dépôt, suivez le [guide Stele View](../view/) pour essayer `twig`, `inertia-vue`, `inertia-react` et `inertia-svelte`. Ces quatre modèles utilisent les archives locales en attendant leur publication. Le démarrage rapide en 1.0.1 ci-dessus prend en charge `base` et `module`.
