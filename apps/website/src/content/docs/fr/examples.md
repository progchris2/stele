---
title: "Applications d’exemple"
description: "Explorez trois requêtes interactives et deux applications indépendantes avec SQLite et Redis."
---

## Essayer sans installation

Ouvrez le [playground](/fr/playground/). Chaque onglet montre la classe TypeScript qui traite la requête. Utilisez des données fictives. Seule la requête affichée est envoyée. Le code est en lecture seule et le serveur n’exécute aucun code fourni par les visiteurs.

| Exemple | Réussite | Erreur à essayer |
| --- | --- | --- |
| Salutation | Saisissez `Zoé` pour tester l’encodage de l’URL | `Ada!` produit un 400 |
| Utilisateur | `2` renvoie Grace Hopper via un service injecté | `42` produit un 404 |
| Validation | Entourez un mot d’espaces pour observer le nettoyage | `Hi` est trop court et produit un 400 |

## Atelier · Réservations SQLite

[Atelier](https://github.com/progchris2/stele/tree/core-v1.0.1/pilots/atelier) coordonne les réservations de salles. Suivez une réservation du contrôleur au calendrier. Comparez une répétition avec la même clé d’idempotence et une seconde réservation du créneau occupé. Un conflit est une réponse métier attendue. Le pilote regroupe les écritures concurrentes en transactions bornées.

## Vigie · Flux d’événements Redis

[Vigie](https://github.com/progchris2/stele/tree/core-v1.0.1/pilots/vigie) conserve des mesures et diffuse des événements envoyés par le serveur. Lisez ensemble les services d’historique et de flux. Observez la reprise par `Last-Event-ID`, sa limite liée à la rétention et la fermeture du flux à l’arrêt.

## Reproduire les contrôles

À la racine du dépôt, avec Bun et Docker, suivez les [prérequis des pilotes](https://github.com/progchris2/stele/blob/core-v1.0.1/pilots/README.md) pour précharger l’image Redis indiquée. Lancez ensuite ces commandes. Chaque pilote installe isolément l’archive locale du framework.

```bash
bun install --frozen-lockfile
bun run pilots:prepare
bun run pilots:verify
```
