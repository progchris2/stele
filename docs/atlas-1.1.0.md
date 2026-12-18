# Atlas · lectures JSON avec Stele Core 1.1.0

**18 décembre 2026 · Mesures locales sur la version candidate.** Sur les quatre passages, à huit clients, remplacer un export de 5 000 résumés par une page de 50 fait passer le débit médian de **1 972 à 4 366 requêtes par seconde**. Chaque réponse du profil mixte représente en moyenne 36,7 ko au lieu de 146,4 ko, soit 75 % de données en moins. La pagination convient à un écran qui affiche une seule page à la fois. Pour récupérer toutes les lignes, il faudrait 100 requêtes de 50 éléments. Ce parcours complet reste à mesurer.

## Reproduire les mesures

Avec Bun 1.4.2 et OrbStack sur Apple Silicon, depuis la racine du dépôt, exécuter les deux campagnes séparément. La [procédure](../pilots/README.md#atlas-et-les-lectures-json) détaille les options. Les [mesures brutes compressées](evidence/atlas-2026-12-18.json.gz) contiennent les quatre passages puis le contrôle continu.

```sh
bun run benchmark:atlas --runs=4
bun run benchmark:atlas --soak=60
```

[Atlas](../pilots/atlas/README.md) génère 10 000 rapports fictifs pour deux hôtels, soit 3 650 000 journées et 446 908 768 octets avec les index et manifestes. Le serveur et le client tournent dans deux processus Linux ARM64. Ils partagent un quota de 1 vCPU et 240 Mio avec le cache disque, sans swap ni réseau extérieur. Le client alterne les deux hôtels et choisit les identifiants par une séquence pseudo-aléatoire reproductible. Il vérifie le statut et l’empreinte SHA-256 de chaque réponse.

Au début de chaque passage, le serveur redémarre et traite 1,5 s de trafic mixte hors mesure. Les sept profils s’enchaînent dans le même ordre pendant 4,5 s chacun. Les clients attendent la fin de chaque réponse avant de relancer une demande. Les temps de réponse incluent la lecture complète du corps. Le débit inclut la vérification des empreintes et le temps nécessaire pour terminer les dernières requêtes.

## Quatre passages

Les **852 240 réponses mesurées** ont toutes le statut et le contenu attendus. Le tableau donne les médianes des quatre mesures de chaque indicateur. Les latences de chaque passage sont arrondies au dixième de milliseconde supérieur avant le calcul des médianes. La mémoire résidente moyenne (RSS) et le temps processeur par demande concernent le serveur.

| Profil | Clients | Req/s | p50 (ms) | p95 (ms) | p99 (ms) | CPU (ms/req) | RSS (Mio) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Détail | 1 | 3 694 | 0,20 | 0,50 | 1,55 | 0,175 | 88,20 |
| Mixte avec export | 8 | 1 972 | 2,45 | 6,15 | 38,95 | 0,315 | 90,86 |
| Export complet | 4 | 725 | 3,35 | 31,30 | 40,45 | 0,845 | 93,98 |
| Page de 25 | 4 | 14 226 | 0,20 | 0,50 | 1,10 | 0,040 | 76,91 |
| Page de 50 | 4 | 12 608 | 0,20 | 0,50 | 1,40 | 0,040 | 75,83 |
| Page de 100 | 4 | 10 389 | 0,30 | 0,60 | 1,45 | 0,050 | 76,04 |
| Mixte avec page de 50 | 8 | 4 366 | 1,00 | 3,20 | 37,30 | 0,140 | 81,00 |

Les deux profils mixtes demandent quatre détails pour une liste. Avec la pagination, le p95 baisse de 48 % et le p99 de seulement 4 %. Le p95 de l’export seul varie de 12,3 à 33,5 ms entre les passages. Pour comprendre les pointes, il faudra distinguer le coût du partage CPU, des accès disque et du traitement HTTP.

Les pages utilisent l’index validé en mémoire. Le détail et l’export relisent un fichier et en contrôlent l’empreinte côté serveur. Les écarts incluent donc la taille des réponses, le mode de lecture et les vérifications d’intégrité. L’ordre fixe et le cache système peuvent aussi influencer les résultats.

## Contrôle continu

Sur 60 secondes de trafic mixte avec export, Atlas a servi **121 520 réponses correctes**, soit 2 025 req/s, avec un p95 de 5,9 ms et un p99 de 38,5 ms. Sur les 1 327 relevés, la RSS moyenne du serveur est de 88,70 Mio et son pic observé de 103,05 Mio. Entre le deuxième et le dernier cinquième des relevés, la moyenne passe de 93,45 à 81,16 Mio. Cet essai court valide le mécanisme de surveillance. Il faudra une campagne longue pour évaluer la stabilité.

Les deux campagnes ont utilisé le même contenu applicatif et la même archive du cœur. Lors des essais, l’horodatage des fichiers temporaires modifiait le SHA-256 de l’archive Atlas. Les deux empreintes initiales ont été reproduites en appliquant les dates de construction respectives aux mêmes fichiers. La préparation des trois pilotes fixe désormais la date des copies temporaires avant compression. Les mesures conservent leurs empreintes originales.

## Portée

Ces chiffres caractérisent Atlas et ses données synthétiques sur une seule machine. Aucun serveur externe, collecteur, navigateur ou service de base de données ne participe à la mesure. Pour décider d’une migration, comparer les versions sur l’application de préproduction avec les mêmes données, les mêmes accès disque et la même pagination. Cette série ne permet pas de départager les moteurs HTTP.
