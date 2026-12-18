# Trois applications indépendantes avec Stele

| Projet | Service métier | Stockage | Adresse par défaut |
| --- | --- | --- | --- |
| [Atelier](atelier/README.md) | Réservations, conflits et annulation | SQLite local | `127.0.0.1:4601` |
| [Vigie](vigie/README.md) | Collecte de mesures, historique et flux SSE | Redis Streams | `127.0.0.1:4602` |
| [Atlas](atlas/README.md) | Rapports hôteliers, exports et pagination | Archives JSON locales | `127.0.0.1:4603` |

Chaque dossier dispose de son manifeste, de son verrou Bun, de son fichier de configuration TypeScript strict et de ses tests. Ses composants Stele sont des classes. Les trois projets importent uniquement l’API publique de Stele. La version testée vient du manifeste du cœur dans le dépôt. Leurs jetons et données sont distincts.

## Préparer les projets

À la racine du dépôt, avec Bun 1.4.2 et tar, exécuter les commandes suivantes.

```sh
bun install --frozen-lockfile
bun run pilots:prepare
```

Cette commande construit le cœur et place dans chaque dossier `vendor/` une archive dont le nom contient son SHA-256. Elle actualise la référence locale dans les trois manifestes et les verrous, ainsi que l’intégrité SHA-512 du cœur. Les versions et empreintes des dépendances tierces restent inchangées. Si le graphe des dépendances du cœur change, revoir et régénérer les trois verrous. Les commandes de vérification, de charge et d’endurance préparent leurs copies dans un dossier temporaire sans modifier les sources. Chaque archive dans `dist/pilots/` embarque le paquet, les sources, les tests et le guide de son projet. Les dépendances tierces sont à installer avec le verrou fourni.

Pour déplacer Atelier dans un nouveau répertoire, par exemple, exécuter ces commandes puis suivre son guide.

```sh
target=$(mktemp -d)
tar -xzf dist/pilots/atelier-1.0.0.tgz -C "$target"
cd "$target/atelier"
bun install --frozen-lockfile --ignore-scripts
bun run test
```

## Rejouer la qualification complète

Le test exige Docker local, le registre pour les installations et audits, et des ports de bouclage temporaires. Précharger l’image Redis indiquée ci-dessous. Le script refuse de télécharger une autre image ou d’agir sur un conteneur portant une autre étiquette.

```sh
docker pull redis@sha256:6ab0b6e7381779332f97b8ca76193e45b0756f38d4c0dcda72dbb3c32061ab99
bun run pilots:verify
(cd dist/pilots && shasum -a 256 -c SHA256SUMS)
```

Le [script de qualification](../packages/core/scripts/qualify-pilots.ts) extrait les archives hors du dépôt. Il contrôle les installations figées, les fichiers de Stele réellement chargés, les audits, le typage, les tests et les contrats OpenAPI. Pour Atlas, la CI teste les appels HTTP, la pagination, l’isolation des hôtels et les défaillances de stockage sur un jeu temporaire de 202 rapports. Le script exécute ensuite les scénarios multiprocessus d’Atelier et Vigie sur des bases temporaires. Seul le Redis de l’essai est suspendu, relancé puis retiré. Les applications reçoivent des jetons générés pour l’occasion. Les résultats d’une exécution réussie se trouvent dans `dist/pilots/results.json`, à comparer avec les empreintes des archives correspondantes.

Le nom de l’archive locale change avec son contenu pour éviter qu’une ancienne copie soit réutilisée par le cache de Bun. Après modification du cœur, `bun run pilots:prepare` actualise les références locales. Vérifier les différences avant de valider les fichiers.

Consulter le [rapport des incidents et des essais](../docs/pilotes-1.0.0.md).

## Benchmarks locaux avec OrbStack

### Atlas et les lectures JSON

Sur un Mac Apple Silicon, démarrer OrbStack et exécuter les commandes souhaitées depuis la racine du dépôt. Le [conteneur Atlas](atlas.Dockerfile) utilise l’archive du cœur local et le verrou Bun du pilote. Il génère 10 000 rapports fictifs à chaque lancement. Prévoir environ 500 Mo pour les données dans la VM, en plus de l’image. Le test s’exécute sans réseau extérieur, sans port publié, sans partage de fichiers et sans Redis. Le serveur, le client et le cache disque partagent un quota de 1 vCPU et 240 Mio, sans swap.

| Commande | Mesure |
| --- | --- |
| `bun run benchmark:atlas` | Un passage de 4,5 s par profil après 1,5 s de chauffe du serveur |
| `bun run benchmark:atlas --runs=4` | Quatre passages sur les mêmes données, avec redémarrage du serveur à chaque tour |
| `bun run benchmark:atlas --runs=10 --seconds=60` | Dix passages de 60 s par profil |
| `bun run benchmark:atlas --soak=3600` | Une heure en charge mixte continue, avec contrôle de la mémoire |

Utiliser de 1 à 10 passages et de 1 à 60 secondes entières par profil. L’option `--soak` s’utilise seule et accepte de 60 à 3 600 secondes. La campagne de charge reste locale.

| Profil | Clients simultanés | Demandes |
| --- | ---: | --- |
| `detail` | 1 | Un rapport choisi selon une séquence pseudo-aléatoire reproductible |
| `mixed` | 8 | Quatre détails puis un export complet, en alternance entre les deux hôtels |
| `list` | 4 | Export de 5 000 résumés |
| `page25`, `page50`, `page100` | 4 | Une page choisie dans l’index du même hôtel, de la taille indiquée |
| `mixedPage50` | 8 | Même séquence que `mixed`, avec une page de 50 résumés à la place de l’export |

Le [client de charge](../packages/core/scripts/atlas-load.ts) attend chaque réponse avant de réémettre sur la même voie. Il vérifie le statut 200 et le SHA-256 du corps pour l’hôtel et la ressource demandés. La latence inclut la réception du corps. Le débit utile (`goodput`) inclut le temps de vérification et l’achèvement des appels déjà lancés. Les percentiles sont arrondis au dixième de milliseconde supérieur.

Chaque fichier `dist/atlas/<horodatage UTC>.json` contient les empreintes des archives, la configuration, les essais hors chauffe et les éventuels échecs. Les compteurs CPU et les échantillons RSS, relevés dans `/proc`, concernent le processus serveur. En endurance, le test compare la moyenne du deuxième cinquième des relevés RSS à celle du dernier cinquième. Une croissance de 10 % ou plus, une erreur HTTP ou une empreinte incorrecte fait échouer le contrôle. Une minute permet de vérifier le fonctionnement du test. Réserver les conclusions de stabilité aux essais longs.

Les pages proviennent de l’index chargé en mémoire. Les exports relisent le fichier complet et en vérifient l’empreinte. Comparer les deux revient à mesurer à la fois le changement de volume et le mode de lecture. Voir le [premier relevé Atlas](../docs/atlas-1.1.0.md).

### Atelier et Vigie à débit imposé

Sur un Mac Apple Silicon, démarrer OrbStack avec au moins 4 processeurs et 5 Gio de mémoire disponibles dans la VM. Utiliser Bun 1.4.2, Git, tar et le client Docker depuis la racine du dépôt. Le script sélectionne explicitement le contexte `orbstack`. Aucun runner GitHub, jeton npm ou service local n’est requis.

| Commande | Profil par application |
| --- | --- |
| `bun run benchmark:load` | Contrôle de la PR de livraison, 5 s à 150 req/s, 10 s à 400 puis 5 s à 200 |
| `bun run benchmark:stress` | Ajoute 10 s à 1 200 et 5 s à 2 400 avant la récupération |
| `bun run benchmark:soak` | Stress suivi de 600 s à 150 req/s. Durée réglable avec `--seconds=60` à `--seconds=3600` |
| `bun run benchmark:report` | Relit la dernière série ou celle désignée par un identifiant |
| `bun run benchmark:compare` | Compare les deux dernières séries ou deux identifiants, référence en premier |

Les trois profils lancent chacun trois essais successifs par défaut. Utiliser `--runs=1` pour une vérification rapide, jusqu’à `--runs=10` pour davantage de répétitions. Éviter les autres charges et empêcher la mise en veille pendant la campagne. Exécuter `bun run pilots:verify` séparément pour les audits, les tests fonctionnels et les incidents simulés.

Le [Dockerfile](benchmark.Dockerfile) utilise les archives du dépôt courant et leurs verrous. Le téléchargement des images et l’installation précèdent la mesure. Chaque essai démarre deux conteneurs Linux ARM64 isolés du réseau extérieur. Le générateur et les deux pilotes partagent 4 vCPU et 4 Gio. Redis dispose de 1 vCPU et 256 Mio. Les images Bun et Redis sont épinglées par empreinte. Seule la boucle locale les relie. Aucun port hôte, dossier du Mac ou socket Docker n’est partagé. SQLite écrit sur un nouveau volume Docker, WAL et synchronisation disque actifs. Le script retire les conteneurs et le volume après chaque essai.

Les résultats restent sous `dist/benchmarks/<identifiant UTC>/`. `metadata.json` décrit la révision Git, l’image et les ressources. L’astérisque après le commit indique des modifications locales. Chaque `trial-N.json` contient les empreintes des archives, les échantillons, les résultats des deux pilotes et les contrôles d’intégrité. `report.md` donne les médianes par palier, le pire p99 et le total des pertes et erreurs. Un échec individuel fait échouer la campagne, même si la médiane est bonne. Pour comparer deux révisions, conserver le même profil, le même nombre de répétitions, la même durée et les mêmes ressources. Les écarts mesurent la seconde série moins la première.

Le générateur active la file bornée décrite ci-dessous. Chaque palier exige un p95 ≤ 50 ms, un p99 ≤ 100 ms et aucune perte ni erreur inattendue. La croissance RSS en endurance doit rester ≤ 32 Mio par pilote. Les contrôles portent aussi sur les réservations, les flux SSE, les quotas et le retour au repos. Les résultats décrivent la machine mesurée. Voir le [rapport OrbStack](../docs/benchmarks-orbstack.md).

## Mesures natives et contrôle GitHub Actions pour Atelier et Vigie

Utiliser la même image Redis préchargée, avec Bun 1.4.2, Docker et tar. À la racine du dépôt, choisir l’une de ces commandes.

| Commande | Profil par application | Résultat dans `dist/pilots/` |
| --- | --- | --- |
| `bun run pilots:load --queue --smoke` | Trois paliers sur 20 secondes, jusqu’à 400 requêtes par seconde | `smoke-queue.json` |
| `bun run pilots:load` | Cinq paliers sur 35 secondes, jusqu’à 2 400 requêtes par seconde | `load.json` |
| `bun run pilots:load --queue` | Mêmes paliers avec attente bornée côté générateur | `load-queue.json` |
| `bun run pilots:soak` | Mêmes paliers puis 600 secondes à 150 requêtes par seconde | `soak.json` |
| `bun run pilots:soak --seconds=1800` | Mêmes paliers puis 30 minutes à débit constant | `soak.json` |

La durée configurable va de 60 à 3 600 secondes. Chaque exécution installe les deux archives dans un espace temporaire et lance leurs tests avant les mesures. Les applications sont sollicitées simultanément. Éviter les autres tâches lourdes pendant les mesures. Aucune adresse de serveur distant ne peut être passée au générateur.

Le scénario crée un historique dans sa propre base SQLite, utilise un conteneur Redis éphémère et génère des secrets distincts. Il remonte le quota de Vigie dans le processus d’essai, pour éviter de limiter le générateur à l’adresse de bouclage. Les 409 attendus font partie du scénario. Une demande non émise, une réponse inattendue, un dépassement des seuils ou une divergence des données font échouer le contrôle. Le champ `failures` synthétise les écarts des campagnes menées à terme.

Par défaut, le générateur refuse immédiatement une nouvelle demande quand 64 appels sont déjà en vol pour le pilote. Avec `--queue`, il conserve au maximum 256 demandes en attente par pilote et écarte celles qui ont dépassé 200 ms avant envoi. Le temps d’attente entre dans les percentiles. Les champs `queued`, `peakQueue` et `expired` décrivent le recours à la file. L’option peut aussi être associée à `pilots:soak` et produit alors `soak-queue.json`. Aucun appel transmis n’est réessayé.

Les fichiers de résultat sont remplacés lors d’une nouvelle exécution du même profil. Conserver ensemble le résultat, les archives et leur manifeste pour comparer plusieurs révisions. Le [rapport de charge et d’endurance](../docs/charge-pilotes-1.0.0.md) précise les scénarios, les seuils et les limites d’interprétation.
