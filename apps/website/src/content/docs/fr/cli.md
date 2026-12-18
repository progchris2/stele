---
title: "Référence du CLI"
description: "Créez une API, un carnet Twig ou un agenda Inertia avec create-stele 1.1.1."
---

Lancez `bunx create-stele@1.1.1` pour répondre aux questions interactives. Pour automatiser la création, indiquez le nom du projet et les trois choix.

```bash
bunx create-stele@1.1.1 inventory --template base --package-manager bun --no-install
cd inventory
bun install
```

## Options

| Argument | Effet |
| --- | --- |
| `project` | Nouveau dossier de 1 à 64 caractères, lettres minuscules, chiffres et tirets internes |
| `--template base` | Application, sondes HTTP, gestion des signaux et tests |
| `--template module` | Ajoute HelloModule, routes, contrôleur et service |
| `--template twig` | Carnet Twig avec compteur Web Component |
| `--template inertia-vue` | Agenda Inertia avec Vue 3 |
| `--template inertia-react` | Agenda Inertia avec React 19 |
| `--template inertia-svelte` | Agenda Inertia avec Svelte 5 |
| `--package-manager` | Sélectionne `bun`, `npm` ou `pnpm` pour installer les dépendances |
| `--install` / `--no-install` | Installe immédiatement ou génère uniquement les fichiers |
| `--help` / `-h` | Affiche l’aide sans créer de dossier |
| `--version` / `-v` | Affiche la version du générateur |

Utilisez les deux dernières options seules. Bun exécute le CLI et l’application quel que soit le gestionnaire choisi. Le CLI refuse les dossiers existants. Si l’installation échoue, conservez les fichiers, vérifiez l’accès au registre et relancez l’installation dans le projet.

## Projets API (base et module)

Le point d’entrée `main.ts` démarre `src/Application.ts` et gère l’arrêt. Le modèle module ajoute `src/modules/hello/`. Les commandes d’inspection utilisent `inspect.ts`.

```bash
bun run typecheck
bun test
bun run routes
bun run openapi > openapi.json
bun run dev
```

Le générateur et le cœur ont des versions indépendantes. La mise à jour du générateur laisse les applications existantes intactes. Pour les faire évoluer, suivez le [guide de migration](../migration/).

## Modèles web

Les quatre modèles web ajoutent [Stele View](../view/) à Core. Les exemples utilisent `stele-core@1.1.1` et `stele-view@1.0.1`. Pour essayer l’agenda Vue, lancez les commandes suivantes.

```sh
bunx create-stele@1.1.1 agenda --template inertia-vue --package-manager bun --install
cd agenda
bun run dev
```

Ouvrez [l’agenda](http://127.0.0.1:4444/). Exécutez `bun run typecheck` puis `bun run test` dans le projet pour compiler les ressources du navigateur avant les tests.
