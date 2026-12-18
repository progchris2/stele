---
title: "Notes de version"
description: "Choisissez une version de Stele et suivez les évolutions du cœur et du générateur."
---

## 1.1.0 · Version candidate du cœur

Les [contrôles d’injection](../services/) refusent les tuples de dépendances incompatibles à l’enregistrement d’une route. Le nouveau type `Inject` vérifie aussi les déclarations isolées. Ajoutez `as const` aux listes de plusieurs services avant la mise à jour. Consultez la [migration](../migration/). La référence API de ce site utilise encore le paquet publié 1.0.1.

Le [comparatif HTTP](../benchmarks/) mesure les performances de la candidate avant et après optimisation. [Atlas](../examples/#atlas) montre comment isoler les rapports JSON de deux hôtels et quand paginer une liste. Consultez la [politique de versions et les limites](../limits/).

## Versions candidates de Stele View 1.0.0 et de create-stele 1.1.0

Les [modèles web](../view/) ajoutent un carnet Twig et des agendas Inertia pour Vue, React et Svelte. Ils utilisent le paquet facultatif `stele-view`. Essayez les archives locales en attendant la publication. Le démarrage rapide sur npm reste en 1.0.1.

## 1.0.1 · Paquets publics npm

- [stele-core 1.0.1](https://github.com/progchris2/stele/releases/tag/core-v1.0.1) adopte le nom npm sans scope. Actualisez la dépendance et les imports. Le contrat des classes reste identique.
- [create-stele 1.0.1](https://github.com/progchris2/stele/releases/tag/create-stele-v1.0.1) génère les deux modèles avec `stele-core@^1.0.1`. Les projets déjà générés conservent leurs fichiers.

Les paquets suivent des versions indépendantes. Cette documentation couvre la paire indiquée ci-dessus. Consultez la [migration](../migration/) avant de mettre à jour un projet.

## 1.0.0 · Première API stable

Ajout de l’inspection des routes, de l’export OpenAPI 3.1.1, des corps obligatoires explicites, de l’arrêt coopératif et de la configuration injectable. Le serveur écoute par défaut sur l’interface locale. Le premier CLI visait la dépendance sous scope. Utilisez la version 1.0.1 pour vos nouveaux projets.

## 0.2.0 · Composants orientés objet

Introduction de l’injection par constructeur, des actions de contrôleurs, des groupes de routes, des middlewares, gardes, validateurs et tests en mémoire. Suppression des points d’entrée publics liés au YAML, aux fonctions libres et au conteneur.

[Historique complet du dépôt](https://github.com/progchris2/stele/blob/develop/CHANGELOG.md)
