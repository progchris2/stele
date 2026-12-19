# Persistance · Collations MySQL et index de relations du 19 décembre 2026

Les deux points P2 de la [revue initiale](revue-persistance-2026-12-19.md) sont corrigés dans le candidat local `stele-orm` 0.1.0. Les API de `stele-database` et de `stele-mongodb` restent inchangées.

## Correspondances MySQL

Avec `utf8mb4_0900_ai_ci`, le test [après les P1](evidence/persistence-p1-2026-12-19.json) trouvait une ligne en SQL et aucune association pour le parent `Stele` et l’enfant `stele`. La [mesure P2](evidence/persistence-p2-2026-12-19.json) retrouve un enfant et, dans l’autre sens, le parent `Stele`. Les valeurs stockées restent intactes.

Le [chargeur](../packages/stele-orm/src/relation-loader.ts) lie les valeurs en paramètres par lots de 500 clés distinctes au maximum. Pour les lots de plusieurs clés texte, il associe chaque valeur à sa position avec [`VALUES ROW` de MySQL 8.0.19 ou ultérieur](https://dev.mysql.com/doc/refman/8.0/en/values.html) et [`ELT`](https://dev.mysql.com/doc/refman/8.4/en/string-functions.html#function_elt). La comparaison applique la [collation de la colonne interrogée](https://dev.mysql.com/doc/refman/8.4/en/charset-collation-coercibility.html). Si les deux colonnes d’une relation de lecture ont des collations différentes, les correspondances peuvent varier selon le sens de chargement.

Les [tests de relations](../packages/stele-orm/tests/relations.test.ts) couvrent les trois types de relation, les accents, la casse, les espaces de fin, les chemins imbriqués et les clés modifiées en mémoire. Sur MySQL 8.4.10, `EXPLAIN` montre un accès `ref` sur l’index de la clé enfant dans le scénario de recherche sélective. Deux clés équivalentes situées de part et d’autre de la limite des 500 partagent la même instance et déclenchent un seul `afterLoad` dans cette branche.

## Index et reprise

- Les [migrations](../packages/stele-orm/README.md#relation-indexes) indexent les clés déclarées avec `.references()`. SQLite et PostgreSQL reçoivent un index explicite si nécessaire. Sur MySQL, [InnoDB fournit l’index de la clé étrangère](https://dev.mysql.com/doc/refman/8.4/en/create-table-foreign-keys.html). Une clé primaire ou unique suffit. Les [tests SQL](../packages/stele-orm/tests/migration-sql.test.ts) vérifient les index présents sur chaque moteur après création, ajout et retour arrière.
- `.index()` demande un index simple sans ajouter de contrainte. Une relation de lecture seule reste sans effet sur le schéma. Les index MySQL sur `TEXT` ou `VARCHAR` de plus de 768 caractères exigent un choix manuel en fonction des [limites du serveur](https://dev.mysql.com/doc/refman/8.4/en/innodb-limits.html).
- Les anciens schémas de version 1 restent lisibles. Sur une table existante, la CLI prépare le SQL dans les deux sens et [bloque son application](../packages/stele-orm/tests/cli.test.ts) tant que le schéma est en attente ou qu’un marqueur de revue subsiste dans l’un des scripts. Vérifier les index hors historique, les dépendances et la durée des verrous. Le [test de reprise SQLite](../packages/stele-orm/tests/sqlite-upgrade.test.ts) combine la normalisation des dates avec la création de l’index après reconstruction et préserve l’historique.

## Mesures locales

Sur 20 000 enfants SQLite, le [scénario](../benchmarks/persistence/review.ts) charge les enfants de 100 parents déjà lus avant et après exécution du `CREATE INDEX` produit par l’ORM. La médiane est divisée par **7,5**. Le plan passe d’un parcours complet à une recherche par index couvrant, avec un tri temporaire pour respecter l’ordre des clés primaires.

| Lecture | Requêtes | Médiane en µs | p95 en µs |
| --- | ---: | ---: | ---: |
| SQLite, 100 parents déjà lus, sans index enfant | 1 | 632,29 | 689,00 |
| SQLite, même lot avec l’index généré | 1 | 83,83 | 98,54 |
| SQLite, 501 parents avec enfants | 3 | 733,58 | 1 780,25 |
| PostgreSQL, 100 parents avec enfants | 2 | 434,08 | 577,63 |
| MySQL, 100 parents avec enfants | 2 | 566,50 | 728,50 |
| MySQL, 100 parents avec un chargement par parent | 101 | 15 665,83 | 16 957,08 |

Bun 1.4.2 sur macOS arm64, SQLite 3.54.0 en mémoire, PostgreSQL 17.12 et MySQL 8.4.10 en conteneurs locaux. Le [protocole](../benchmarks/persistence/measure.ts) effectue 20 lectures d’échauffement et 100 lectures séquentielles par scénario. Le [jeu serveur](../benchmarks/persistence/server-checks.ts) comporte 100 parents et 100 enfants. Ces mesures décrivent les jeux d’essai, sans concurrence ni charge réseau distante.

## Contrôles avant publication

1. `bun run test:persistence --measure` a exécuté 158 tests sur 17 fichiers avec SQLite, PostgreSQL, MySQL et un replica set MongoDB local. Les [résultats bruts](evidence/persistence-p2-2026-12-19.json) complètent les mesures P1.
2. `bun run release:local` a réussi après installation avec le verrou figé. La vérification inclut les types, le lint, les essais des [consommateurs de l’archive](../packages/stele-orm/tests/consumer.ts.txt), la CLI installée, les audits et l’installation npm des dépendances locales de l’ORM sans remplacement. Sur 773 tests, 770 ont réussi et les trois essais MongoDB sans serveur ont été ignorés. Ceux-ci ont été exécutés dans la campagne précédente. Les deux totaux se recouvrent.
3. Les neuf empreintes du lot local ont été vérifiées. Les archives de Database, ORM et MongoDB reconstruites depuis les sources dans un répertoire isolé sont identiques octet par octet aux candidates.

La [procédure de première publication](publication.md#qualifier-les-paquets-de-persistance) prévoit de rendre disponible une version compatible de `stele-database` sur npm avant `stele-orm`. La livraison MongoDB est indépendante. La campagne locale ne vérifie ni les protections distantes GitHub et npm, ni la connexion MongoDB authentifiée avec TLS, ni la bascule entre primaires. Aucun paquet n’a été publié.
