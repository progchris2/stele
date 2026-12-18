---
title: "Versions et limites"
description: "Vérifiez la compatibilité des versions, la taille des requêtes, les flux et les transports pris en charge."
---

## Choisir une version

Les exemples et la [référence API](../api/) utilisent **stele-core 1.0.1**, publié sur npm. La [candidate 1.1.0](../migration/) ajoute des contrôles TypeScript sur l’injection et optimise le traitement HTTP. Le [comparatif](../benchmarks/) précise le code mesuré.

Le générateur et le cœur évoluent indépendamment. Une release GitHub identifie une archive. Chaque paquet nécessite une approbation séparée sur npm. Vérifiez le registre avant toute mise à jour.

```bash
npm view stele-core version
npm view create-stele version
```

| Changement | Politique |
| --- | --- |
| Correctif | Corrections compatibles dans la même version mineure |
| Version mineure | Ajouts compatibles à l’API dans la même version majeure |
| Version majeure | Ruptures du contrat documenté. Consultez d’abord le guide de migration. |

Le contrat couvre les exports à la racine du paquet, le comportement documenté et les options du CLI. Les chemins internes et les scripts de vérification peuvent changer. Le générateur accepte `stele-core@^1.0.1`. Une nouvelle installation peut donc sélectionner une version 1.x ultérieure. Versionnez le verrou et utilisez `bun install --frozen-lockfile` pour reproduire une installation.

## Vérifier les besoins de votre projet

| Besoin | Comportement actuel |
| --- | --- |
| Corps des requêtes HTTP | Réglez la limite du serveur entre 1 et 16 384 octets. La valeur par défaut et le plafond sont de 16 Kio. Le transport peut refuser la requête avant le contrôleur. |
| Envoi de fichiers | Le serveur met le corps en mémoire. Le validateur intégré attend du JSON. Stele ne gère pas les gros transferts multipart en flux. Utilisez un service de dépôt dédié et envoyez une référence à Stele. |
| Réponses en flux | Renvoyez une `Response` Web et observez `ctx.signal` et `ctx.draining`. Déclarez chaque producteur avec `ctx.track(response, promise)`. Stele ne détecte pas les travaux cachés. Vigie illustre les événements envoyés par le serveur (SSE). |
| WebSockets | Le routeur HTTP public ne fournit aucune API de mise à niveau ou de messages WebSocket. Utilisez un point d’accès distinct pour les échanges bidirectionnels. |
| Plusieurs instances | Les quotas par défaut sont locaux au processus. Utilisez un [compteur partagé](../configuration/) et testez sur le réseau. |
| Contrats d’API | [OpenAPI](../openapi/) ne déduit ni l’authentification ni les schémas de réponse. Les chemins facultatifs donnent au plus 32 variantes. |
| Tests | Les tests en mémoire exercent la logique applicative. Ouvrez un port pour tester les déconnexions, les limites du transport, les quotas et les métriques. |

Consultez le [routage](../routing/), le [cycle de vie](../deployment/) et les [notes de version](../changelog/).
