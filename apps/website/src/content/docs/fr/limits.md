---
title: "Versions et limites"
description: "Vérifiez la compatibilité des versions, la taille des requêtes, les flux et les transports pris en charge."
---

## Choisir une version

| Paquet npm | Utilisation dans ce guide |
| --- | --- |
| [stele-core 1.2.0](https://www.npmjs.com/package/stele-core/v/1.2.0) | Serveur HTTP, injection et [référence API](../api/) |
| [@progchris/stele-cli 0.1.0](https://www.npmjs.com/package/@progchris/stele-cli/v/0.1.0) | [Commande `stele`](../cli/) incluse avec Core |
| [stele-migrations 0.1.0](https://www.npmjs.com/package/stele-migrations/v/0.1.0) | Simulation et suivi des migrations |
| [stele-scheduler 0.1.0](https://www.npmjs.com/package/stele-scheduler/v/0.1.0) | Planification du nettoyage des archives |
| [stele-view 1.0.1](https://www.npmjs.com/package/stele-view/v/1.0.1) | Rendu facultatif avec [Twig, Inertia et Web Components](../view/) |
| [create-stele 1.3.0](https://www.npmjs.com/package/create-stele/v/1.3.0) | [Générateur](../cli/) de projets API et web |
| [stele-database 0.1.0](https://www.npmjs.com/package/stele-database/v/0.1.0) | [Requêtes et transactions SQL](../persistence/) |
| [stele-orm 0.1.0](https://www.npmjs.com/package/stele-orm/v/0.1.0) | [Entités et migrations](../persistence/) |
| [stele-mongodb 0.1.0](https://www.npmjs.com/package/stele-mongodb/v/0.1.0) | [Collections et dépôts de documents](../persistence/) |

Chaque paquet a sa propre version et nécessite une approbation séparée sur npm. Vérifiez les dernières versions du registre avant une [mise à jour](../migration/).

```bash
npm view stele-core version
npm view @progchris/stele-cli version
npm view stele-migrations version
npm view stele-scheduler version
npm view stele-view version
npm view create-stele version
npm view stele-database version
npm view stele-orm version
npm view stele-mongodb version
```

| Changement | Politique |
| --- | --- |
| Correctif | Corrections compatibles dans la même version mineure |
| Version mineure | Ajouts compatibles à l’API dans la même version majeure |
| Version majeure | Ruptures du contrat documenté. Consultez d’abord le guide de migration. |

Le contrat public couvre les exports à la racine, les points d’entrée documentés des paquets, les comportements décrits et les options du CLI. Les chemins internes et les scripts de vérification peuvent changer. Le modèle hexagonal demande `stele-core@^1.2.0`, avec ou sans persistance. Les autres modèles utilisent `stele-core@^1.0.1` par défaut ou `stele-core@^1.1.1` avec la persistance. Les modèles web ajoutent `stele-view@^1.0.0`. Une nouvelle installation peut donc sélectionner une version 1.x ultérieure. Versionnez le verrou et utilisez `bun install --frozen-lockfile` pour reproduire une installation.

## Vérifier les besoins de votre projet

| Besoin | Comportement actuel |
| --- | --- |
| Corps des requêtes HTTP | Chaque route accepte par défaut 16 Kio, ou moins si le plafond du serveur est inférieur. Pour accepter davantage, réglez [les deux limites](../configuration/). Le serveur peut refuser un corps trop volumineux avant le contrôleur. |
| Envoi de fichiers | Par défaut, le serveur lit le corps en mémoire. Pour lire un flux, réglez `transport.bufferRequestBody` sur `false` et utilisez `ctx.streamBody()`. Le validateur intégré attend du JSON. Utilisez un analyseur dédié pour les corps multipart. |
| Réponses en flux | Renvoyez une `Response` Web et observez `ctx.signal` et `ctx.draining`. Déclarez chaque producteur avec `ctx.track(response, promise)`. Stele ne détecte pas les travaux cachés. Vigie illustre les événements envoyés par le serveur (SSE). |
| WebSockets | Le routeur HTTP public ne fournit aucune API de mise à niveau ou de messages WebSocket. Utilisez un point d’accès distinct pour les échanges bidirectionnels. |
| Plusieurs instances | Les quotas par défaut sont locaux au processus. Utilisez un [compteur partagé](../configuration/) et testez sur le réseau. |
| Contrats d’API | Déclarez explicitement `docs.responseSchema` et `securitySchemes` dans [OpenAPI](../openapi/). Les chemins facultatifs donnent au plus 32 variantes. |
| Tests | Les tests en mémoire exercent la logique applicative. Ouvrez un port pour tester les déconnexions, les limites du transport, les quotas et les métriques. |

Consultez le [routage](../routing/), le [cycle de vie](../deployment/) et les [notes de version](../changelog/).
