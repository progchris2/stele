---
title: "Mesures de performance"
description: "Reproduisez les essais de charge et interprétez les résultats publiés des pilotes."
---

## Une route JSON sur Bun

Le 18 décembre 2026, trois serveurs ont reçu la même requête `GET /users/:id` et renvoyé le même JSON. Chacun a tourné seul avec Bun 1.4.2 sur un Apple M5 Pro, macOS ARM64. Un processus distinct a généré la charge sur la même machine. Chaque serveur est passé une fois en première, deuxième et troisième position.

| Serveur | Débit médian en requêtes/s | Médiane des p95 |
| --- | ---: | ---: |
| Stele Core 1.1.0 candidate | 40 171 | 0,740 ms |
| Hono 5.0.3 | 132 394 | 0,150 ms |
| NestJS 12.7.3 avec Express | 80 866 | 0,375 ms |

Chacune des neuf séries comprend 8 000 requêtes d’échauffement puis 192 000 requêtes mesurées avec 16 clients simultanés. Les 1 728 000 réponses mesurées ont satisfait les contrôles du statut, du type de contenu et du corps. Stele obtient le débit le plus faible sur ce scénario. Les piles HTTP et les traitements par défaut diffèrent. La route n’utilise ni base de données, ni TLS, ni validation métier. Ces résultats décrivent uniquement cet essai.

L’archive locale de la candidate Stele Core pesait **44 336 octets compressés**. Cette taille exclut les dépendances et ne mesure pas la mémoire utilisée. Consultez [le code et les mesures brutes](https://github.com/progchris2/stele/tree/develop/benchmarks/http). Pour rejouer la campagne, partez de la racine du dépôt sur une machine au repos.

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
