---
title: "Mesures de performance"
description: "Reproduisez les essais de charge et interprétez les résultats publiés des pilotes."
---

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
