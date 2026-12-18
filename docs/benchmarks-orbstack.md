# Atelier et Vigie sous OrbStack

**18 décembre 2026.** La [PR nº 2](https://github.com/progchris2/stele/pull/2) a échoué deux fois sur la pointe de cinq secondes à 2 400 requêtes par seconde par pilote. Sur GitHub Actions, Atelier a perdu [627 demandes](https://github.com/progchris2/stele/actions/runs/50187176417/attempts/1) puis [2 383](https://github.com/progchris2/stele/actions/runs/50187176417/attempts/2). Les mesures locales ci-dessous comparent les variantes sur un même Mac. Elles ne prédisent pas le débit sur un runner hébergé.

## Protocole

Les deux pilotes et le générateur partagent 4 vCPU et 4 Gio sous Linux ARM64 avec Bun 1.4.2. Redis dispose de 1 vCPU et 256 Mio. Chaque essai repart avec un volume Docker neuf et 50 000 réservations historiques. Les deux pilotes reçoivent simultanément 150, 400, 1 200, 2 400 puis 200 requêtes par seconde pendant respectivement 5, 10, 10, 5 puis 5 secondes. Chaque série de trois essais propose 178 500 demandes au total.

La latence inclut l’attente dans la file du générateur. Chaque palier exige un p95 ≤ 50 ms et un p99 ≤ 100 ms pour chaque pilote. Une perte, une erreur inattendue ou une incohérence suffit à faire échouer la campagne. Les conflits métier conformes au scénario sont comptés comme des réponses valides.

La référence utilise le code d’Atelier de `8317e548`. Toutes les séries utilisent le même cœur Stele 1.0.0. Le [guide de reproduction](../pilots/README.md#benchmarks-locaux-avec-orbstack) explique comment conserver les résultats et comparer deux séries.

## Évolution d’Atelier

Le service préparait une transaction par réservation et relisait les données par identifiant après chaque insertion ou rejeu. Il réutilise maintenant ses requêtes, récupère directement la ligne créée et regroupe au plus 32 demandes par transaction immédiate. Il envoie les réponses après validation du lot. Les traitements conservent les contrôles d’idempotence et de chevauchement sous verrou.

| Variante, trois essais chacune | Pertes à 2 400 req/s | p99 médian à 2 400 req/s | Essais en échec, tous paliers et pilotes confondus |
| --- | ---: | ---: | --- |
| Référence | 184 | 50,2 ms | 2 sur 3, dont un p99 de 633,6 ms à 400 req/s |
| Regroupement fixe sur 5 ms | 0 | 14,8 ms | 1 sur 3, p99 de 112 ms en récupération |
| Attente adaptative et UUIDv7 | 0 | 15,7 ms | 1 sur 3, p99 de 185,9 ms en récupération |
| Même traitement, checkpoints à 256 pages et synchronisation complète | 0 | 15,9 ms | 1 sur 3, les deux pilotes à 1 200 req/s |
| Contrôle avec les mêmes réglages SQLite | 0 | 14,8 ms | 0 sur 3 |

Le regroupement a un coût à charge modérée. Sur la première série avec checkpoints à 256 pages, le p99 médian d’Atelier à 400 req/s est passé de 8,8 à 14,2 ms. Le pire p99 de ce palier est passé de 633,6 à 14,9 ms.

Lors de la dégradation simultanée à 1 200 req/s, le générateur a perdu 1 942 demandes pour Atelier et 938 pour Vigie. Les deux files ont atteint 256 entrées. Ce résultat reste un échec. La cause du ralentissement commun n’est pas établie. La série de contrôle ajoute les compteurs CPU du conteneur et utilise `caffeinate -i` pendant les mesures. Les seuils et les quotas restent identiques.

La série de contrôle a validé 178 500 demandes. Aucun palier n’a enregistré de limitation par le quota CPU du conteneur pendant ces trois essais. Cette observation ne permet pas de conclure sur l’incident précédent.

| Palier | p95 médian Atelier | p99 médian Atelier | Pire p99 Atelier | p99 médian Vigie |
| --- | ---: | ---: | ---: | ---: |
| 400 req/s | 9,3 ms | 12,5 ms | 19,7 ms | 6,1 ms |
| 1 200 req/s | 11,4 ms | 14,2 ms | 15,2 ms | 5,1 ms |
| 2 400 req/s | 11,7 ms | 14,8 ms | 15,7 ms | 5,5 ms |
| Récupération à 200 req/s | 9,3 ms | 11,9 ms | 12,0 ms | 8,1 ms |

Les [mesures brutes compressées](evidence/orbstack-2026-12-18.json.gz) regroupent les cinq séries dans l’ordre du tableau et le contrôle de livraison local. Les identifiants UTC correspondent aux répertoires créés par les commandes `benchmark:*`. Les essais sur l’arbre de travail portent le commit de départ et le marqueur `dirty`. Les empreintes des archives effectivement installées figurent dans chaque essai.

## Dix minutes d’endurance

Une [campagne complète](evidence/orbstack-endurance-2026-12-18.json.gz) lancée avec `caffeinate -i bun run benchmark:soak --runs=1` a validé 239 500 demandes sur les deux pilotes, sans perte ni erreur inattendue. Après les cinq paliers, chaque pilote a traité 90 000 demandes en dix minutes à 150 req/s.

| Sur les 600 secondes à débit constant | Atelier | Vigie |
| --- | ---: | ---: |
| p95 | 8,7 ms | 6,8 ms |
| p99 | 10,9 ms | 8,1 ms |
| Évolution de la mémoire résidente | +1,90 Mio | −1,51 Mio |

La variation de mémoire compare les médianes des 30 premiers et des 30 derniers relevés sur les 301 échantillons de chaque processus. Le seuil est de +32 Mio. Sur l’ensemble des paliers, Atelier a persisté 23 950 créations sans chevauchement. Les huit lecteurs de Vigie ont chacun reçu les 23 950 événements dans l’ordre attendu. Un essai de dix minutes ne permet pas de conclure sur plusieurs jours de fonctionnement.

## Contrôle de livraison

Le contrôle GitHub `Pilot load` conserve le préchauffage, le palier à 400 req/s et la récupération. Le profil Docker correspondant a validé 11 500 demandes avec un p99 à 400 req/s de 11,3 ms pour Atelier et 6,4 ms pour Vigie. Les essais multiprocessus vérifient séparément les conflits entre deux instances, les rejeux, la persistance après redémarrage et la reprise de Vigie après indisponibilité de Redis. Les tests de stress et d’endurance sont disponibles en local.
