# Persistance · Vérification des corrections P1 du 19 décembre 2026

Les quatre points prioritaires de la [revue initiale](revue-persistance-2026-12-19.md) ont été traités dans le dépôt. La qualification est locale. La première livraison reste conditionnée aux vérifications distantes et à l’autorisation du propriétaire.

## Résultats

| Contrôle | Avant | Après |
| --- | --- | --- |
| Réouverture SQLite après une migration | Contrainte déclarée mais inactive, enfant orphelin accepté | Clés étrangères actives, insertion refusée, zéro violation |
| Égalité sur la date SQLite retournée par `.defaultNow()` | Aucune correspondance | Une correspondance, date stockée et paramètre ISO identiques |
| Défaut `2147483648` sur un `INTEGER` serveur | Échec de la création MySQL ou de l’insertion PostgreSQL | Refus à la génération, avant toute requête |
| Sélection et qualification | Trois paquets proposés, aucune archive de persistance dans la livraison | Six cibles avec version, tag et empreinte propres, vérification des dépendances de l’ORM |

Les sorties [SQLite d’origine](evidence/persistence-sqlite-2026-12-19.json) et [serveurs d’origine](evidence/persistence-servers-2026-12-19.json) sont conservées. Les [mesures après correction](evidence/persistence-p1-2026-12-19.json) proviennent de `bun run test:persistence --measure` sur macOS arm64 avec Bun 1.4.2.

## Base existante

- **Intégrité.** L’[adaptateur](../packages/stele-database/src/bun-sql.adapter.ts) initialise chaque connexion SQLite avant sa première requête ou transaction. `migration:status` compte les violations historiques en lecture seule. La correction des lignes reste à décider selon les données métier.
- **Dates.** Un ancien défaut SQLite déclenche une [migration à compléter](../packages/stele-orm/README.md#upgrade-an-earlier-sqlite-candidate). Le fichier déjà appliqué et son empreinte restent inchangés. Le [test de reprise](../packages/stele-orm/tests/sqlite-upgrade.test.ts) vérifie la réouverture, les recherches indexées, le refus d’une migration incomplète et le rollback d’une erreur en fin de script. Cette reprise a aussi révélé une exécution partielle de scripts contenant `INSERT … SELECT` avec Bun SQL 1.4.2. La CLI utilise désormais une seule connexion native `bun:sqlite` pour le script et l’historique.
- **Entiers.** Les [tests sur moteurs réels](../packages/stele-orm/tests/migration-sql.test.ts) vérifient les deux bornes signées sur 32 bits et les dépassements. SQLite conserve les entiers sûrs de JavaScript. Un ancien défaut hors plage reste lisible dans le schéma historique afin de préparer sa correction.

## Livraison

1. `bun run test:persistence --measure` a exécuté 145 tests sur 16 fichiers avec SQLite, PostgreSQL, MySQL et un replica set MongoDB. Les bases CLI sont distinctes et les conteneurs temporaires sont arrêtés à la sortie.
2. `bun run release:local` a réussi avec 760 tests, les contrôles de types et de lint, l’installation des six archives et les audits. Les trois essais MongoDB ignorés sans serveur sont couverts par la première commande. Les deux suites ont des tests communs. Les neuf empreintes du lot local ont été vérifiées. Les trois archives de persistance reconstruites dans un répertoire isolé sont identiques octet par octet aux candidates.
3. La répétition locale installe les archives Core et Database avec l’ORM via npm sans `overrides`. Le contrôle de livraison réel utilise les versions du registre. Le 19 décembre, npm a renvoyé 404 pour `stele-database`. Il faut donc rendre disponible une version compatible de Database avant de livrer l’ORM. MongoDB peut suivre son propre calendrier.
4. Les [étapes distantes](publication.md#qualifier-les-paquets-de-persistance) restent à vérifier sur GitHub et npm, notamment les protections des tags, les environnements et l’initialisation des noms. Aucun tag, dépôt npm ou déploiement distant n’a été réalisé.

## Points encore ouverts

La différence de casse des clés texte MySQL reste reproductible avec `utf8mb4_0900_ai_ci` (une ligne SQL, aucune association chargée). La gestion des index de relations reste applicative. Ces deux P2 sont à traiter séparément. Les essais MongoDB sur un nœud ne qualifient ni TLS authentifié ni la bascule entre primaires.
