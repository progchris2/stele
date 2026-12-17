# Deux applications indépendantes avec Stele 1.0.0

| Projet | Service métier | Stockage | Adresse par défaut |
| --- | --- | --- | --- |
| [Atelier](atelier/README.md) | Réservations, conflits et annulation | SQLite local | `127.0.0.1:4601` |
| [Vigie](vigie/README.md) | Collecte de mesures, historique et flux SSE | Redis Streams | `127.0.0.1:4602` |

Chaque dossier dispose de son manifeste, de son verrou Bun, de son fichier de configuration TypeScript strict et de ses tests. Ses composants Stele sont des classes. Les deux projets importent uniquement l’API publique de Stele. Leurs jetons et données sont distincts.

## Préparer les projets

À la racine du dépôt, avec Bun 1.4.2 et tar, exécuter les commandes suivantes.

```sh
bun install --frozen-lockfile
bun run pilots:prepare
```

Cette commande construit le cœur et place dans chaque dossier `vendor/` une archive dont le nom contient son SHA-256. Elle actualise la référence locale dans les deux manifestes et les verrous, ainsi que l’intégrité SHA-512 du cœur. Les versions et empreintes des dépendances tierces restent inchangées. Si le graphe des dépendances du cœur change, revoir et régénérer les deux verrous. Les commandes de vérification, de charge et d’endurance préparent leurs copies dans un dossier temporaire sans modifier les sources. Chaque archive dans `dist/pilots/` embarque le paquet, les sources, les tests et le guide de son projet. Les dépendances tierces sont à installer avec le verrou fourni.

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

Le [script de qualification](../packages/core/scripts/qualify-pilots.ts) extrait les archives hors du dépôt. Il contrôle les installations figées, les fichiers de Stele réellement chargés, les audits, le typage, les tests et les contrats OpenAPI. Il exécute ensuite les scénarios multiprocessus sur des bases temporaires. Seul le Redis de l’essai est suspendu, relancé puis retiré. Les applications reçoivent des jetons générés pour l’occasion. Les résultats d’une exécution réussie se trouvent dans `dist/pilots/results.json`, à comparer avec les empreintes des archives correspondantes.

Les verrous identifient le cœur testé par son SHA-512. Après une modification volontaire du paquet, vérifier les différences, reconstruire l’archive et régénérer les deux verrous avec Bun dans des copies propres avant de requalifier. Une installation obtenue par mise à jour en place peut conserver l’ancienne empreinte.

Consulter le [rapport des incidents et des essais](../docs/pilotes-1.0.0.md).

## Mesurer la charge et l’endurance

Utiliser la même image Redis préchargée, avec Bun 1.4.2, Docker et tar. À la racine du dépôt, choisir l’une de ces commandes.

| Commande | Profil par application | Résultat dans `dist/pilots/` |
| --- | --- | --- |
| `bun run pilots:load` | Cinq paliers sur 35 secondes, jusqu’à 2 400 requêtes par seconde | `load.json` |
| `bun run pilots:load --queue` | Mêmes paliers avec attente bornée côté générateur | `load-queue.json` |
| `bun run pilots:soak` | Mêmes paliers puis 600 secondes à 150 requêtes par seconde | `soak.json` |
| `bun run pilots:soak --seconds=1800` | Mêmes paliers puis 30 minutes à débit constant | `soak.json` |

La durée configurable va de 60 à 3 600 secondes. Chaque exécution installe les deux archives dans un espace temporaire et lance leurs tests avant les mesures. Les applications sont sollicitées simultanément. Éviter les autres tâches lourdes pendant les mesures. Aucune adresse de serveur distant ne peut être passée au générateur.

Le scénario crée un historique dans sa propre base SQLite, utilise un conteneur Redis éphémère et génère des secrets distincts. Il remonte le quota de Vigie dans le processus d’essai, pour éviter de limiter le générateur à l’adresse de bouclage. Les 409 attendus font partie du scénario. Une demande non émise, une réponse inattendue, un dépassement des seuils ou une divergence des données font échouer le contrôle. Le champ `failures` synthétise les écarts des campagnes menées à terme.

Par défaut, le générateur refuse immédiatement une nouvelle demande quand 64 appels sont déjà en vol pour le pilote. Avec `--queue`, il conserve au maximum 256 demandes en attente par pilote et écarte celles qui ont dépassé 200 ms avant envoi. Le temps d’attente entre dans les percentiles. Les champs `queued`, `peakQueue` et `expired` décrivent le recours à la file. L’option peut aussi être associée à `pilots:soak` et produit alors `soak-queue.json`. Aucun appel transmis n’est réessayé.

Les fichiers de résultat sont remplacés lors d’une nouvelle exécution du même profil. Conserver ensemble le résultat, les archives et leur manifeste pour comparer plusieurs révisions. Le [rapport de charge et d’endurance](../docs/charge-pilotes-1.0.0.md) précise les scénarios, les seuils et les limites d’interprétation.
