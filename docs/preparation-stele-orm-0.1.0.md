# Première livraison de stele-orm 0.1.0

**19 décembre 2026 — candidat vérifié en local.** La [version publique de Database](preparation-stele-database-0.1.0.md) permet de qualifier l’ORM sans remplacer les dépendances de l’application. La prochaine PR de livraison de `develop` vers `main` doit sélectionner uniquement `stele-orm`. La PR de travail vers `develop` garde toutes les cases de livraison décochées.

## Candidat local

| Élément | Valeur |
| --- | --- |
| Archive | `dist/candidates/stele-orm-v0.1.0/stele-orm-0.1.0.tgz` |
| SHA-256 | `6ea820edf7d0e571aae006227091c1b633ed589738610a561d457648add5403f` |
| Contenu | 19 fichiers, dont le manifeste, la licence, le guide, l’exécutable et 15 fichiers TypeScript sous `src/` |
| Taille | 34 303 octets compressés, 112 058 octets décompressés |
| Compatibilité | Bun ≥ 1.4.2, `stele-core@^1.1.1`, `stele-database@^0.1.0` |
| Tag prévu | `stele-orm-v0.1.0` |

Une deuxième construction avec Bun 1.4.2 a produit une archive identique. La simulation `npm stage publish --dry-run` a confirmé le nom, la version, le tag `latest` et le contenu de l’archive. Aucune soumission réelle n’a été faite.

## Reproduire les contrôles

Depuis la racine du dépôt avec Bun, npm et Docker, exécuter les commandes suivantes.

```sh
bun install --frozen-lockfile
bun run test:persistence
bun run release:local
bun packages/create-stele/scripts/verify-orm-peers.ts
(cd dist/1.1.1 && shasum -a 256 -c SHA256SUMS)
```

- Les 158 tests dédiés ont réussi sur SQLite, PostgreSQL, MySQL et MongoDB. La suite générale a réussi 788 tests. Elle en a ignoré trois qui nécessitent un serveur MongoDB et qui ont tourné dans la campagne dédiée. Les deux totaux se recouvrent.
- Les neuf empreintes du lot local ont été vérifiées. L’archive SQL est restée identique à la version publique.
- Le [contrôle des dépendances de l’ORM](../packages/create-stele/scripts/verify-orm-peers.ts) a installé le candidat avec `stele-core@1.1.1` et `stele-database@0.1.0` depuis npm. Le [consommateur SQLite](../packages/stele-orm/tests/consumer.ts.txt) vérifie notamment l’injection, le CRUD, les relations et les hooks. Le [test de régression](../packages/create-stele/scripts/verify-orm-peers.test.ts) vérifie le rejet d’un paquet dont le manifeste est valide mais dont les exports sont absents.
- Deux applications isolées, installées respectivement avec Bun et npm sans `overrides`, ont passé le contrôle TypeScript strict et le consommateur SQLite. Pour chacune, la [CLI installée](../packages/stele-orm/README.md#migration-cli) a généré une migration, puis son état est passé de `pending` à `applied` et de nouveau à `pending` après annulation sur une base jetable.

## Avant la première soumission

1. Recontrôler le nom npm, la file des demandes et le tag avant la livraison. Au 19 décembre, le registre répondait HTTP 404 pour l’ORM, la file était vide et aucun tag ORM n’existait. La règle des tags était active. L’environnement `npm-stele-orm` autorisait uniquement la branche `main`, avec la même option de contournement administrateur que `npm-core`.
2. Après les contrôles de la PR de travail, vérifier la [sélection ORM seule](publication.md#préparer-une-release), la CI, le plan de livraison et les tests de charge sur la PR vers `main`.
3. Après la fusion, attendre **Release** et **Prepare npm approval**. Pour la première soumission, télécharger l’archive GitHub du commit fusionné et son `SHA256SUMS`. Comparer les empreintes avec celles des workflows. Suivre la [procédure d’initialisation](publication.md#initialisation-dun-nouveau-nom) après autorisation du propriétaire. La réservation publique et l’approbation de `0.1.0` sont deux opérations distinctes.

MongoDB reste indépendant. Sa première livraison nécessitera notamment des essais de connexion authentifiée avec TLS et de bascule entre primaires. Le générateur `create-stele@1.2.0` attend la disponibilité des trois paquets sur npm et le succès de la vérification en mode `registry`.
