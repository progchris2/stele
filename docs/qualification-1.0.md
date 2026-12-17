# Qualification locale de Stele 1.0.0

Ce rapport identifie la première construction locale. Les [essais ultérieurs avec deux applications pilotes](pilotes-1.0.0.md) ont entraîné une reconstruction du cœur 1.0.0 avant publication. Les empreintes et les décomptes de chaque campagne restent distincts.

## Résultats du 17 décembre 2026

Le cœur et le CLI portent la version 1.0.0. Les [résultats extraits des deux exécutions](evidence/stele-1.0.0-2026-12-17/checks.json) et les [sommes de contrôle macOS](evidence/stele-1.0.0-2026-12-17/macos-SHA256SUMS) identifient la livraison locale. Les mesures sont celles d’un hôte ARM64, avec Linux dans un conteneur temporaire et copie des sources sans les dépendances locales.

| Environnement, Bun 1.4.2 | Tests | Appels mesurés | Pire p95 par série | Pire p99 par série |
|---|---|---|---|---|
| [macOS](evidence/stele-1.0.0-2026-12-17/load-macos.json) | 569/569, 59 fichiers | 2 400 | 0,65 ms | 0,86 ms |
| [Linux](evidence/stele-1.0.0-2026-12-17/load-linux.json) | 569/569, 59 fichiers | 2 400 | 1,71 ms | 2,60 ms |

- Les deux contrôles ont vérifié le typage, le lint des 30 fichiers distribués du cœur, les 18 classes exportées, les consommateurs installés, 54 assertions sur les sondes et 442 sur les journaux. Les sorties 0, 1 et 137 correspondent aux trois scénarios attendus d’arrêt sous trafic.
- Les sept avis initiaux concernaient les dépendances de développement. Les correctifs ont mis à niveau cross-spawn, semver et Vite. Le passage à la configuration native d’ESLint a permis de retirer l’adaptateur historique et d’imposer minimatch 11.0.15 dans le verrouillage. Cette substitution dépasse la plage déclarée par certains outils de développement. Le lint fait partie des contrôles obligatoires. L’audit final n’a renvoyé aucun avis connu sur les 201 paquets du dépôt et les 31 contrôlés dans l’installation des archives.
- Le [pilote Docker](evidence/stele-1.0.0-2026-12-17/deployment.json) a refusé la promotion de B indisponible, vérifié le maintien de A, activé B sain, puis recréé A depuis la même image. Les deux images et les conteneurs de l’essai ont été retirés. Cette vérification observe les réponses et l’identité des versions.
- La [sonde Redis](evidence/stele-1.0.0-2026-12-17/redis.json) utilise le code source public avec ioredis et Redis 7.4.9. Trois cycles de panne et de reprise ont conservé le client. Lors de la pause, 32 demandes simultanées et cinq reprises ont partagé une opération. La fermeture a supprimé la connexion et le conteneur.
- Le parcours du README a réussi sur une copie Linux propre jusqu’à l’export JSON et à la réponse attendue de `GET /hello/Stele`. Aucun essai d’utilisabilité externe n’a eu lieu.

## Reproduire

Exécuter `bun install --frozen-lockfile` puis `bun run release:local`. Dans `dist/1.0.0`, utiliser `shasum -a 256 -c SHA256SUMS` sur macOS ou `sha256sum --check SHA256SUMS` sous Linux. Pour le pilote, précharger l’image de base indiquée dans `dist/1.0.0/pilot/Dockerfile`, puis exécuter `bun run qualify:deployment` à la racine. Les ports hôte sont éphémères.

Pour Redis, le script requiert l’image Linux ARM64 identifiée dans la preuve et un fichier de sortie neuf. Lancer `bun run packages/core/scripts/verify-redis-readiness.ts --run --evidence dist/redis-check.json`. Le pilote utilise des données éphémères.

Le [workflow](../.github/workflows/verify.yml) est configuré pour vérifier les changements et produire les [artefacts de CI](https://docs.github.com/en/actions/tutorials/store-and-share-data) sur demande ou sur un tag de version concordant. Il n’a pas été exécuté à distance. Aucun dépôt distant, canal privé confirmé, retour des deux pilotes externes ou autorisation de publication ne fait partie de cet essai.

## Protocole avant exécution

Le contrôle porte sur les archives installées de la version courante. Utiliser Bun 1.4.2. Les données de performance et les images historiques du dépôt gardent leur portée initiale.

1. Exécuter `bun install --frozen-lockfile`, `bun audit` puis `bun run verify`. À la création des artefacts, contrôler aussi le verrouillage d’un consommateur isolé du cœur et du CLI.
2. Charger depuis l’archive une application avec un service injecté, un contrôleur de lecture et une sonde. Écouter en boucle locale. Exécuter 100 appels de préchauffage puis trois séries de 800 GET avec huit clients concurrents en boucle fermée. Attendre la lecture du JSON et vérifier chaque identifiant. Rejeter toute erreur, toute réponse hors délai de 2 s, un p95 supérieur à 50 ms ou un p99 supérieur à 200 ms sur une série. Mesurer la mémoire résidente du processus commun client et serveur. Ces seuils vérifient le scénario local sans constituer un engagement de capacité.
3. Entre les séries, faire échouer la sonde, vérifier que la disponibilité passe à 503 et que la vivacité reste à 200. Rétablir la dépendance puis vérifier le retour à 200. Contrôler les métriques et la fermeture.
4. Tester la construction et le retour arrière du pilote stateless sur Docker avec deux images identifiées par leur empreinte. Ouvrir les ports uniquement sur le loopback hôte. Un mauvais B doit rester indisponible et laisser A répondre. Réutiliser la même image B avec la dépendance saine puis retirer A et recréer A depuis son identifiant initial. Exiger une réponse de chaque version attendue, les codes des sondes et la fermeture des processus. Les contrôles de trafic en cours et de fermeture du port de supervision s’exécutent séparément dans `bun run verify`.
5. Vérifier les sommes SHA-256 et la correspondance des versions des deux archives. La chaîne livre des artefacts locaux ou de CI. Toute publication publique et toute mise en service distante requièrent une autorisation séparée.

## Limites

Le pilote ne couvre ni persistance, ni restauration de données, ni bascule d’un répartiteur externe. Le contrôle automatisé ne remplace pas les retours des équipes pilotes, la revue des mainteneurs ou l’étude d’utilisabilité prévue dans le suivi.
