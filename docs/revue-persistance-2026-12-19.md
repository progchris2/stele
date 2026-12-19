# Revue de la persistance Stele du 19 décembre 2026

**Recommandation — différer la première publication SQL.** Une base SQLite migrée accepte des lignes orphelines à sa réouverture. Deux autres défauts touchent les valeurs par défaut de l’ORM. Les trois paquets peuvent déjà servir à des essais locaux avec des données jetables.

| Candidat 0.1.0 | Décision proposée | Condition de publication |
| --- | --- | --- |
| [stele-database](../packages/stele-database/README.md) | Bloqué | Corriger l’intégrité SQLite (1) et qualifier la livraison (4). |
| [stele-orm](../packages/stele-orm/README.md) | Bloqué | Valider le paquet SQL, les dates (2), les entiers (3) et la livraison (4). Fixer le contrat des clés texte (5). |
| [stele-mongodb](../packages/stele-mongodb/README.md) | Essais indépendants possibles | Qualifier sa livraison (4), vérifier une connexion authentifiée avec TLS et une reprise après changement de primaire. |

La revue porte sur l’arbre de travail local à partir de `e94ac9d`, y compris les candidats non commités. Les propositions ci-dessous restent à valider. Aucun correctif n’a été appliqué aux sources de `stele-database` ou de `stele-orm`.

## Constats prioritaires

### 1 · P1 · SQLite accepte un enfant sans parent après une migration

**Reproduit.** Le [moteur de migrations](../packages/stele-orm/src/migration-runner.ts#L126) active les contraintes sur sa connexion. L’[adaptateur SQL](../packages/stele-database/src/bun-sql.adapter.ts#L79) ouvre ensuite une autre connexion et le [service](../packages/stele-database/src/database.service.ts#L84) exécute seulement `SELECT 1`. SQLite applique ce [réglage par connexion](https://www.sqlite.org/foreignkeys.html#fk_enable). Le [test existant](../packages/stele-orm/tests/migration-sql.test.ts#L60) l’active manuellement.

Après `writeMigration`, `up` et réouverture du fichier, la table déclare une contrainte, mais `PRAGMA foreign_keys` vaut 0. Le repository insère un enfant pointant vers le parent inexistant 999. `PRAGMA foreign_key_check` signale une violation. Voir les [résultats SQLite](evidence/persistence-sqlite-2026-12-19.json).

**Correction proposée.** Activer puis vérifier les contraintes à chaque ouverture SQLite dans l’adaptateur, avant toute transaction. Signaler les violations historiques sans supprimer de lignes. Le test doit reprendre le trajet migration → fermeture → démarrage de l’application et vérifier le refus de l’insertion ainsi que de la suppression d’un parent référencé, sans réglage dans le test.

### 2 · P1 · SQLite perd la correspondance d’une date fournie par la base

**Reproduit.** [Le générateur](../packages/stele-orm/src/migration-sql.ts#L49) émet `CURRENT_TIMESTAMP` pour `.defaultNow()`. [SQLite produit du texte UTC avec une espace](https://www.sqlite.org/lang_createtable.html#the_default_clause), par exemple `2026-12-19 12:46:08`. À la relecture, [le convertisseur](../packages/stele-orm/src/conversion.ts#L78) lie `2026-12-19T12:46:08.000Z`. La comparaison de ces textes échoue.

Le filtre `count({ id, created: parent.created })` renvoie **0** pour la valeur générée et **1** pour le même instant inséré explicitement via l’ORM. Le problème concerne l’égalité après hydratation.

**Correction proposée.** Générer un format UTC commun avec millisecondes et prévoir la normalisation contrôlée des colonnes existantes. Vérifier `create`, `findBy`, `count` et les dates fixes sur une base neuve puis sur un fichier existant. Préserver l’usage des index lors des recherches.

### 3 · P1 · Une valeur entière validée produit une migration inutilisable

**Reproduit sur deux moteurs.** [Le validateur](../packages/stele-orm/src/column.ts#L60) accepte les entiers sûrs de JavaScript. Le [schéma](../packages/stele-orm/src/migration-schema.ts#L155) reprend ce contrôle. [Le SQL généré](../packages/stele-orm/src/migration-sql.ts#L18) utilise `INTEGER`, limité à 2 147 483 647 en positif sur [PostgreSQL 17](https://www.postgresql.org/docs/17/datatype-numeric.html) et [MySQL 8.4](https://dev.mysql.com/doc/refman/8.4/en/integer-types.html).

`Column.integer().default(2147483648)` produit une liste de tâches manuelles vide. MySQL refuse la création de table. PostgreSQL la crée, puis la première insertion utilisant le défaut échoue avec `integer out of range`. Voir les [observations serveur](evidence/persistence-servers-2026-12-19.json).

**Arbitrage à valider.** Le plus simple pour 0.1 est de contrôler la plage du type SQL à la génération et à l’écriture pour les moteurs concernés. Un type `bigint` explicite permettrait des valeurs plus grandes et demanderait un contrat de conversion supplémentaire. Tester les deux bornes signées, les dépassements, les valeurs par défaut et les écritures explicites.

### 4 · P1 livraison · Les archives sont installables, le workflow ne les sélectionne pas

**Vérifié par lecture et installation locale.** Le [contrôle des archives](../packages/core/scripts/verify-package.ts#L283) vérifie un consommateur TypeScript par paquet, les erreurs de type attendues et la CLI installée. Il remplace localement le pair SQL de l’ORM. Le [sélecteur de publication](../.github/workflows/publish.yml#L9) et [ReleaseTarget](../packages/create-stele/scripts/release-target.ts#L18) ne connaissent que le cœur, le générateur et la vue. La [CI](../.github/workflows/ci.yml#L46) ne provisionne aucun des serveurs vérifiés ici. Une exécution standard peut donc réussir sans les tester.

**Avant publication.** Étendre la sélection, la fabrication et la vérification des archives, puis répéter le workflow sans distribution. Prévoir des bases éphémères pour la CI avec vérification explicite de la présence des moteurs. Valider `stele-database` avant `stele-orm` et tester la résolution de la dépendance SQL sans remplacement local. `stele-mongodb` a son propre calendrier. Suivre les [étapes de publication du dépôt](publication.md) et les contrôles de [contribution](../CONTRIBUTING.md#maintenance-and-releases).

### 5 · P2 · Des clés texte équivalentes pour MySQL donnent une relation vide

**Limite documentée et reproduite.** Avec `utf8mb4_0900_ai_ci`, le parent `Stele` et la clé enfant `stele` correspondent dans MySQL. La contrainte accepte la ligne et le filtre SQL en trouve une. [Le chargeur](../packages/stele-orm/src/relation-loader.ts#L157) groupe les résultats par clé JavaScript exacte. `with: ["members"]` renvoie une liste vide. Le [guide](../packages/stele-orm/README.md#load-relations) demande déjà de conserver la même casse. Les [comparaisons MySQL](https://dev.mysql.com/doc/refman/8.4/en/case-sensitivity.html) dépendent de la collation.

**Décision proposée.** Pour 0.1, expliciter l’exigence d’une représentation canonique et fournir un test avec une collation compatible. À terme, faire résoudre la correspondance par SQL si le produit doit suivre toutes les collations. Une simple conversion en minuscules ne couvre pas les règles d’accentuation.

## Architecture et sécurité

- **Séparation des responsabilités.** Le service SQL possède les connexions et le contexte transactionnel. Le Query Builder compile les opérations. Le repository générique les réutilise et l’ORM ajoute conversion, métadonnées et suivi. Le [suivi des changements](../packages/stele-orm/src/entity-repository.ts#L48) est local à chaque repository. Les entités chargées comme relations restent détachées. Les [tests des hooks](../packages/stele-orm/tests/hooks.test.ts#L229) couvrent le rollback des écritures associées. Garder les effets externes hors des hooks exécutés avant commit.
- **Requêtes SQL.** Le [compilateur](../packages/stele-database/src/query-compiler.ts#L71) valide les identifiants, lie les valeurs et refuse les modifications dépourvues de filtre. Les [tests](../packages/stele-database/tests/query-builder.test.ts#L156) vérifient ces garanties. L’[API SQL directe](../packages/stele-database/src/bun-sql.adapter.ts#L21) exécute le texte fourni. Réserver celui-ci au code de confiance, lier les valeurs et limiter explicitement les champs modifiables selon les droits de l’utilisateur. Voir les [recommandations OWASP](https://cheatsheetseries.owasp.org/cheatsheets/SQL_Injection_Prevention_Cheat_Sheet.html).
- **Migrations.** Le contrôle de [l’historique](../packages/stele-orm/src/migration-history.ts#L45) détecte les fichiers modifiés après application. La configuration TypeScript et les scripts SQL exigent une revue préalable. Une empreinte cohérente ne garantit ni la provenance des scripts ni la conformité du schéma réel. Séparer les privilèges DDL des droits applicatifs. Prévoir une procédure de reprise des états intermédiaires MySQL en raison des [commits implicites du DDL](https://dev.mysql.com/doc/refman/8.4/en/implicit-commit.html). Les [tests CLI](../packages/stele-orm/tests/cli.test.ts#L73) vérifient verrous, historique et interruptions.
- **MongoDB.** Seul le paquet optionnel embarque le pilote officiel. Le lien vers SQL est une dépendance de développement pour les tests. Les transactions sont indépendantes entre moteurs. Le [service](../packages/stele-mongodb/src/mongo.service.ts) propage la session et expire les handles après chaque tentative. Les [tests réels](../packages/stele-mongodb/tests/integration.test.ts) vérifient coexistence, isolation, commit et rollback. La sonde contrôle la connexion. Les applications doivent valider les entrées, borner leurs lectures et construire elles-mêmes les filtres et opérateurs selon les [conseils OWASP pour NoSQL](https://cheatsheetseries.owasp.org/cheatsheets/NoSQL_Security_Cheat_Sheet.html). Le [pilote](https://www.mongodb.com/docs/drivers/node/current/crud/transactions/) peut rejouer la fonction transactionnelle. Exécuter les opérations séquentiellement.
- **Dépendances.** `bun audit` n’a signalé aucun avis sur les 235 paquets contrôlés dans le verrou racine le 19 décembre. Ce contrôle ne couvre pas les images serveur, les configurations de production ou les autorisations propres aux applications.

## Mesures

Bun 1.4.2, macOS arm64, SQLite 3.54.0 en mémoire, PostgreSQL 17.12 et MySQL 8.4.10 dans Docker sur la boucle locale. Le [protocole](../benchmarks/persistence/measure.ts) exécute 20 lectures d’échauffement puis 100 lectures séquentielles par scénario. Les appels comptés sont les requêtes de lecture vues par le service. Les durées incluent l’attente du pilote. Un enfant par parent, sans hook utilisateur.

| Lecture de 100 parents et 100 enfants | SQL par lecture | SQLite p50 / p95 | PostgreSQL p50 / p95 | MySQL p50 / p95 |
| --- | ---: | ---: | ---: | ---: |
| `with` groupé | 2 | 0,191 / 0,360 ms | 0,677 / 1,356 ms | 0,719 / 0,858 ms |
| `load` dans une boucle | 101 | 0,846 / 1,822 ms | 15,305 / 19,451 ms | 16,139 / 28,617 ms |

Le regroupement réduit les allers-retours sur les trois moteurs. À 501 parents sur SQLite, le découpage en [lots de 500](../packages/stele-orm/src/relation-loader.ts#L38) produit trois lectures, avec une médiane de 0,784 ms. Un hook `afterLoad` qui interroge la base pour chaque objet réintroduirait des requêtes individuelles puisque [chaque appel est attendu](../packages/stele-orm/src/hooks.ts#L91).

| SQLite, médianes et p95 en µs | p50 | p95 |
| --- | ---: | ---: |
| SQL lié, une ligne | 10,50 | 22,42 |
| Query Builder, une ligne | 9,96 | 24,12 |
| Repository, une ligne | 8,71 | 15,67 |
| ORM, une ligne | 11,58 | 19,58 |
| Repository, 100 lignes | 22,42 | 31,17 |
| ORM, 100 entités suivies | 93,71 | 140,96 |
| Enfants de 100 parents déjà lus, sans index | 657,08 | 784,33 |
| Même chargement avec index sur la clé étrangère | 89,54 | 171,71 |

**P2 performance.** Sur 20 000 enfants, le plan de lecture passe de `SCAN children` à une recherche par index. Le gain médian est de 7,3 fois. Le [générateur](../packages/stele-orm/src/migration-sql.ts#L90) émet la contrainte et laisse les index secondaires au schéma applicatif. Prévoir un exemple d’index explicite et conserver ce contrôle de plan. Pour les listes en lecture seule, mesurer une projection du Query Builder avant d’optimiser l’hydratation.

Les jeux de données diffèrent entre SQLite (20 000 parents et enfants, lectures sélectives) et les serveurs (100 de chaque, clés texte uniformisées après le contrôle de casse). Comparer les stratégies au sein d’un moteur. Les faibles écarts sur une ligne ne permettent pas de classer les couches. Ces mesures locales ne prédisent ni le débit concurrent, ni les coûts réseau distants, ni la mémoire à grande échelle. MongoDB a fait l’objet de tests fonctionnels sur un replica set local à un nœud, sans mesure de charge, de bascule ou de TLS.

## Vérification et reproduction

- `bun run verify` avec les quatre moteurs actifs a réussi. **795 tests sur 85 fichiers**, contrôles TypeScript, lint, build et consommateurs des archives compris dans la chaîne de vérification. La CLI installée a généré, appliqué et annulé une migration SQLite.
- La suite ciblée de persistance a réussi indépendamment, **132 tests sur 15 fichiers** inclus dans la campagne complète. Les scénarios de diagnostic des sections 1 à 3 et 5 produisent des observations séparées des assertions de la suite.
- MongoDB 8.0.40, pilote `mongodb` 7.10.1. Les tests de transaction demandent un [déploiement compatible](https://www.mongodb.com/docs/manual/core/transactions-production-consideration/). Les trois conteneurs de la revue ont été arrêtés.

Depuis la racine, utiliser des bases de test jetables. Renseigner `STELE_TEST_POSTGRES_URL`, `STELE_TEST_MYSQL_URL` et `STELE_TEST_MONGODB_URL`. Réserver `STELE_TEST_MIGRATION_POSTGRES_URL` et `STELE_TEST_MIGRATION_MYSQL_URL` aux essais de la CLI, qui manipulent les tables de test et l’historique. Sans ces variables, les cas correspondants sont omis.

```sh
bun install --frozen-lockfile --ignore-scripts
bun audit
bun --bun vitest run packages/stele-database packages/stele-orm packages/stele-mongodb
bun run verify
bun benchmarks/persistence/review.ts
bun benchmarks/persistence/server-checks.ts
```

Le [diagnostic SQLite](../benchmarks/persistence/review.ts) utilise un fichier temporaire pour la réouverture et une base en mémoire pour les mesures. Le [diagnostic serveur](../benchmarks/persistence/server-checks.ts) crée puis supprime ses propres tables à noms uniques. Les sorties de référence sont conservées pour [SQLite](evidence/persistence-sqlite-2026-12-19.json) et [PostgreSQL et MySQL](evidence/persistence-servers-2026-12-19.json).
