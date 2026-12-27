---
title: "Mesures de performance"
description: "Reproduisez les essais de charge et interprétez les résultats publiés des pilotes."
---

## Requêtes JSON avec Core 1.2.0

Le 27 décembre 2026, nous avons testé l’archive de [stele-core 1.2.0](https://github.com/progchris2/stele/releases/tag/core-v1.2.0) sur un Mac Apple M5 Pro avec Bun 1.4.2. L’archive compressée pèse 77 712 octets hors dépendances. Son empreinte SHA-256 correspond à celle du paquet publié.

| Requête | Requêtes/s | p99 (ms) | CPU (µs/requête) | Pic RSS (Mio) |
| --- | ---: | ---: | ---: | ---: |
| GET utilisateur | 102 393 | 0,560 | 10,1 | 70,0 |
| POST panier | 86 156 | 0,625 | 12,2 | 61,4 |
| POST panier + 12 000 octets | 62 702 | 0,956 | 21,3 | 55,9 |
| POST panier + 1 Mio | 3 185 | 9,911 | 528,2 | 70,2 |

Le GET renvoie un identifiant. Le POST vérifie trois articles et calcule le prix du panier. Les deux gros POST ajoutent au JSON un champ de texte de la taille indiquée et utilisent le validateur UTF-8 strict. Pour le dernier scénario, nous avons relevé les [deux limites de taille](../configuration/) à 1 200 000 octets.

Chaque valeur est la médiane de 16 essais, ou 14 pour 1 Mio. Seize clients en boucle fermée partageaient la machine avec le serveur, dans un processus distinct, en HTTP local. Chaque essai mesurait respectivement 80 000, 48 000, 24 000 ou 1 024 requêtes après préchauffage. La latence inclut la lecture complète de la réponse. Le CPU cumule les temps utilisateur et système du serveur. Le pic RSS couvre tout le processus serveur, préchauffage compris.

Ces mesures dépendent de la machine et de la charge. Le protocole diffère de celui de la campagne 1.1.0 ci-dessous. Les deux tableaux ne permettent pas de calculer un gain entre versions.

## Une route JSON sur Bun

Le 18 décembre 2026, nous avons mesuré la même route `GET /users/:id` avant et après l’optimisation de Stele Core. Le débit médian de Stele a été **multiplié par 2,59**. L’écart avec Hono est passé de 67,5 % à 16,5 % du débit de Hono. Sur ce seul test, Stele a dépassé NestJS avec Express de 22,6 % après optimisation.

| Serveur | Requêtes/s avant → après | p95 avant → après |
| --- | ---: | ---: |
| Stele Core 1.1.0 | 41 691 → 108 137 | 0,650 → 0,229 ms |
| Hono 5.0.3 | 128 103 → 129 538 | 0,173 → 0,157 ms |
| NestJS 12.7.3 avec Express | 89 057 → 88 193 | 0,288 → 0,291 ms |

Stele confie directement à Bun le JSON qu’il sérialise quand aucun middleware n’a accès à la réponse. Les métriques internes de ces requêtes s’arrêtent à cette remise. Le client du benchmark mesure toujours la latence jusqu’à la lecture complète du corps. Les réponses natives, les flux et les réponses accessibles aux middlewares conservent leur suivi.

### Comment lire les chiffres

Les valeurs sont les médianes de trois essais par serveur et par campagne, avec rotation de l’ordre de passage. Chaque serveur tournait seul sur Bun 1.4.2, avec un processus client séparé sur le même Apple M5 Pro sous macOS ARM64. Les 16 clients ont envoyé 8 000 requêtes d’échauffement puis 192 000 requêtes mesurées par essai. Les 3 456 000 réponses mesurées ont satisfait les contrôles du statut, du type de contenu et du corps.

Hono et NestJS ont été remesurés sans modification. Les piles HTTP et les traitements par défaut diffèrent. Cette route n’utilise ni base de données, ni TLS, ni validation métier. Lors d’un essai séparé avec cette même version, Atelier (SQLite) et Vigie (Redis) ont chacun traité 29 750 requêtes sans échec ni abandon, dont une pointe de cinq secondes à 2 400 requêtes/s. Ce pic ne garantit pas un débit soutenu.

Le comparatif utilise le code source. L’archive correspondante du cœur pesait 45 294 octets. L’archive de **stele-core 1.1.1** pesait **44 365 octets compressés**. Les tailles des archives excluent les dépendances et ne mesurent pas la mémoire utilisée. Les débits du tableau ont été mesurés sur la version 1.1.0. Le [rapport et les mesures brutes](https://github.com/progchris2/stele/blob/develop/benchmarks/http/pipeline-1.1.0.md) indiquent les deux révisions testées. Pour chaque révision, partez de la racine du dépôt sur une machine au repos.

```bash
bun install --frozen-lockfile
cd benchmarks/http
bun install --frozen-lockfile --ignore-scripts
bun run typecheck
bun run compare > comparison.json
```

## Atlas

Un tableau de bord a-t-il besoin des 5 000 résumés d’un hôtel ? Avec [Atlas](../examples/#atlas), demander une page de 50 réduit la taille moyenne des réponses en trafic mixte de **146,4 ko à 36,7 ko**. Chaque profil mixte enchaîne quatre lectures de rapports individuels et une demande de liste. Atlas extrait la page d’un index en mémoire. Pour l’export, il relit le fichier d’index complet et vérifie son intégrité. La taille des réponses et la méthode de lecture influencent toutes deux les résultats.

| Profil | Clients | Requêtes/s | p95 | p99 |
| --- | ---: | ---: | ---: | ---: |
| Détail | 1 | 3 694 | 0,50 ms | 1,55 ms |
| Mixte avec export complet | 8 | 1 972 | 6,15 ms | 38,95 ms |
| Export complet | 4 | 725 | 31,30 ms | 40,45 ms |
| Page de 25 | 4 | 14 226 | 0,50 ms | 1,10 ms |
| Page de 50 | 4 | 12 608 | 0,50 ms | 1,40 ms |
| Page de 100 | 4 | 10 389 | 0,60 ms | 1,45 ms |
| Mixte avec page de 50 | 8 | 4 366 | 3,20 ms | 37,30 ms |

La pagination profite davantage aux requêtes courantes qu’aux plus lentes. En trafic mixte, le p95 baisse de 48 % et le p99 de 4 %. Pour afficher 50 lignes à l’écran, demandez une page. Pour télécharger toutes les lignes, comparez un export unique à 100 demandes de pages consécutives avant de choisir. Cet essai mesure une seule page à la fois.

Le 18 décembre 2026, Core 1.1.0 a tourné avec Bun 1.4.2 sous OrbStack sur Linux ARM64. Le serveur, le client et le cache disque partageaient 1 vCPU et 240 Mio. Le tableau présente les médianes de quatre passages de 4,5 secondes par profil sur 10 000 rapports fictifs. Les 852 240 réponses mesurées ont satisfait les contrôles du statut et de l’empreinte SHA-256. Un essai mixte séparé de 60 secondes a validé 121 520 réponses supplémentaires. Il faudra des essais plus longs pour évaluer la stabilité mémoire.

Sur un Mac Apple Silicon avec OrbStack démarré, lancez ces commandes à la racine de `develop` pour reproduire les deux essais locaux. Consultez le [rapport et les données brutes](https://github.com/progchris2/stele/blob/develop/docs/atlas-1.1.0.md) pour connaître les limites du protocole.

```bash
bun run benchmark:atlas --runs=4
bun run benchmark:atlas --soak=60
```

## Atelier et Vigie

Le [rapport du 17 décembre 2026](https://github.com/progchris2/stele/blob/core-v1.0.1/docs/charge-pilotes-1.0.0.md) porte sur les **pilotes 1.0.0**. Les deux processus ont tourné simultanément pendant dix minutes à 150 requêtes métier par seconde chacun, après les paliers de charge. Ces mesures locales sur données synthétiques ne prédisent pas la capacité de votre infrastructure.

| Fenêtre de dix minutes | Atelier | Vigie |
| --- | ---: | ---: |
| Requêtes validées | 90 000 | 90 000 |
| Médiane | 2,9 ms | 3,3 ms |
| p95 | 5,1 ms | 5,6 ms |
| p99 | 6,3 ms | 6,9 ms |

La pointe de 2 400 requêtes/s n’a pas été reproductible à chaque essai avec abandon immédiat par le générateur. Comparez les requêtes prévues, terminées, abandonnées et échouées en plus de la latence. Une file bornée modifie l’interprétation des résultats.

### Reproduire un contrôle

Depuis le dépôt, suivez le [guide Docker et OrbStack](https://github.com/progchris2/stele/blob/core-v1.0.1/pilots/README.md). Conservez l’architecture, les limites de la machine virtuelle, le disque et les versions pour chaque série.

```bash
bun install --frozen-lockfile
bun run benchmark:load --runs=1
bun run benchmark:report
```

La PR de livraison contrôle Atelier et Vigie jusqu’à 400 requêtes/s chacun. La CI vérifie l’API d’Atlas sur un jeu réduit. Le test de charge d’Atlas s’exécute en local. Utilisez `benchmark:stress` pour les paliers supérieurs et `benchmark:soak` pour l’endurance. Vérifiez la cohérence des données et la reprise avant d’interpréter le débit.
