---
title: "Mesures de performance"
description: "Reproduisez les essais de charge et interprétez les résultats publiés des pilotes."
---

## Une route JSON sur Bun

Le 18 décembre 2026, nous avons mesuré la même route `GET /users/:id` avant et après l’optimisation de Stele Core. Le débit médian de Stele a été **multiplié par 2,59**. L’écart avec Hono est passé de 67,5 % à 16,5 % du débit de Hono. Sur ce seul test, Stele a dépassé NestJS avec Express de 22,6 % après optimisation.

| Serveur | Requêtes/s avant → après | p95 avant → après |
| --- | ---: | ---: |
| Stele Core 1.1.0 candidate | 41 691 → 108 137 | 0,650 → 0,229 ms |
| Hono 5.0.3 | 128 103 → 129 538 | 0,173 → 0,157 ms |
| NestJS 12.7.3 avec Express | 89 057 → 88 193 | 0,288 → 0,291 ms |

Stele confie directement à Bun le JSON qu’il sérialise quand aucun middleware n’a accès à la réponse. Les métriques internes de ces requêtes s’arrêtent à cette remise. Le client du benchmark mesure toujours la latence jusqu’à la lecture complète du corps. Les réponses natives, les flux et les réponses accessibles aux middlewares conservent leur suivi.

### Comment lire les chiffres

Les valeurs sont les médianes de trois essais par serveur et par campagne, avec rotation de l’ordre de passage. Chaque serveur tournait seul sur Bun 1.4.2, avec un processus client séparé sur le même Apple M5 Pro sous macOS ARM64. Les 16 clients ont envoyé 8 000 requêtes d’échauffement puis 192 000 requêtes mesurées par essai. Les 3 456 000 réponses mesurées ont satisfait les contrôles du statut, du type de contenu et du corps.

Hono et NestJS ont été remesurés sans modification. Les piles HTTP et les traitements par défaut diffèrent. Cette route n’utilise ni base de données, ni TLS, ni validation métier. Lors d’un essai séparé avec cette même version candidate, Atelier (SQLite) et Vigie (Redis) ont chacun traité 29 750 requêtes sans échec ni abandon, dont une pointe de cinq secondes à 2 400 requêtes/s. Ce pic ne garantit pas un débit soutenu.

Le comparatif utilise le code source. L’archive correspondante du cœur pesait 45 294 octets. Après mise à jour du README, la candidate pèse **44 366 octets compressés**. Cette taille exclut les dépendances et ne mesure pas la mémoire utilisée. Le [rapport et les mesures brutes](https://github.com/progchris2/stele/blob/develop/benchmarks/http/pipeline-1.1.0.md) indiquent les deux révisions testées. Pour chaque révision, partez de la racine du dépôt sur une machine au repos.

```bash
bun install --frozen-lockfile
cd benchmarks/http
bun install --frozen-lockfile --ignore-scripts
bun run typecheck
bun run compare > comparison.json
```

## Périmètre des mesures

Le [rapport du 17 décembre 2026](https://github.com/progchris2/stele/blob/core-v1.0.1/docs/charge-pilotes-1.0.0.md) porte sur les **pilotes 1.0.0**. Les deux processus ont tourné simultanément pendant dix minutes à 150 requêtes métier par seconde chacun, après les paliers de charge. Ces mesures locales sur données synthétiques ne prédisent pas la capacité de votre infrastructure.

| Fenêtre de dix minutes | Atelier | Vigie |
| --- | ---: | ---: |
| Requêtes validées | 90 000 | 90 000 |
| Médiane | 2,9 ms | 3,3 ms |
| p95 | 5,1 ms | 5,6 ms |
| p99 | 6,3 ms | 6,9 ms |

La pointe de 2 400 requêtes/s n’a pas été reproductible à chaque essai avec abandon immédiat par le générateur. Comparez les requêtes prévues, terminées, abandonnées et échouées en plus de la latence. Une file bornée modifie l’interprétation des résultats.

## Reproduire un contrôle

Depuis le dépôt, suivez le [guide Docker et OrbStack](https://github.com/progchris2/stele/blob/core-v1.0.1/pilots/README.md). Conservez l’architecture, les limites de la machine virtuelle, le disque et les versions pour chaque série.

```bash
bun install --frozen-lockfile
bun run benchmark:load --runs=1
bun run benchmark:report
```

La PR de livraison exécute un contrôle court avec une pointe à 400 requêtes/s par pilote. Utilisez `benchmark:stress` pour les paliers supérieurs et `benchmark:soak` pour l’endurance. Vérifiez la cohérence des données et la reprise avant d’interpréter le débit.
