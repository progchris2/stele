# Première livraison de stele-mongodb 0.1.0

**19 décembre 2026 — [version publiée sur npm](https://www.npmjs.com/package/stele-mongodb/v/0.1.0)** à 15 h 07 UTC sous `latest`. Le [paquet](../packages/stele-mongodb/README.md) requiert Bun ≥ 1.4.2 et `stele-core@^1.1.1`. Il fonctionne sans SQL ni ORM. La préparation précise l’accès public dans le manifeste et conserve le code existant.

La [livraison GitHub](https://github.com/progchris2/stele/releases/tag/stele-mongodb-v0.1.0) correspond au commit de fusion de la [PR #19](https://github.com/progchris2/stele/pull/19). L’archive publique est identique au candidat, à la reconstruction du tag et à la demande npm. Les installations isolées avec npm et Bun ont réussi avec Core 1.1.1 et le pilote 7.10.1.

## Archive vérifiée

- `dist/candidates/stele-mongodb-v0.1.0/stele-mongodb-0.1.0.tgz` de 6 577 octets, identique à la sortie de `bun run release:local`.
- SHA-256 `bb427411a8ff051728b0211f9d4cb6a1944a0ae23ef34f31c19f210bbf1d8232`.
- Installation figée réussie, neuf empreintes valides. Suite générale de 788 tests réussis et trois ignorés. Les 158 tests de `bun run test:persistence` couvrent les quatre moteurs, y compris les tests MongoDB ignorés par la suite générale. Les deux décomptes se recoupent.

## Vérifications complémentaires hors CI

1. Installer l’archive avec Core 1.1.1 depuis npm dans un projet vierge avec `--strict-peer-deps --ignore-scripts`. Le [consommateur](../packages/stele-mongodb/tests/consumer.ts.txt) a passé le typage strict et l’exécution sous Bun avec le pilote MongoDB 7.10.1.
2. Démarrer trois processus MongoDB de la [même image que la CI](../packages/create-stele/scripts/verify-persistence.sh) dans un conteneur temporaire. Utiliser trois répertoires distincts, un replica set, une clé interne, TLS obligatoire et une autorité éphémère. Deux démarrages ont échoué comme prévu avec un mauvais mot de passe puis sans autorité de confiance.
3. Démarrer le service avec un compte limité à `readWrite` sur la base de test. Vérifier la sonde et créer un document. Depuis une connexion d’administration distincte, exécuter `replSetStepDown` pour 60 secondes et vérifier le changement de primaire avec `hello`. Avec la même instance de service, la sonde, la relecture, la mise à jour en transaction et la suppression ont réussi. Cette élection planifiée sur un seul hôte ne teste ni la perte d’un hôte ni une interruption en pleine transaction.
4. Générer une application avec l’archive de `create-stele@1.2.0` et `--with orm,mongodb,view`. Dans une copie temporaire du [contrôle](../packages/create-stele/scripts/verify-extensions.ts), remplacer uniquement la dépendance MongoDB de l’application par son archive. Les tests, le typage et les imports ont réussi avec Core 1.1.1, View 1.0.1, Database et ORM 0.1.0 depuis npm.
