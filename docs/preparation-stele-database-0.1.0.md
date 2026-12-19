# Première livraison de stele-database 0.1.0

**Publication confirmée le 19 décembre 2026.** La [PR #15](https://github.com/progchris2/stele/pull/15) a livré uniquement [`stele-database@0.1.0`](https://www.npmjs.com/package/stele-database/v/0.1.0). Le registre public a renvoyé `latest = 0.1.0`. L’archive téléchargée depuis npm est identique à la [release GitHub](https://github.com/progchris2/stele/releases/tag/stele-database-v0.1.0) et au candidat ci-dessous. L’installation sans cache ni identifiants, avec `stele-core@1.1.1`, a passé le contrôle TypeScript et le consommateur SQLite en mémoire.

## Archive vérifiée

| Élément | Valeur |
| --- | --- |
| Tag | `stele-database-v0.1.0` |
| Fichier local | `dist/candidates/stele-database-v0.1.0/stele-database-0.1.0.tgz` |
| SHA-256 local | `0859cb571f5d6b524780a50e9d098f6f099313bae4da65c9ece2f8282a55d476` |
| Prérequis | Bun 1.4.2 ou ultérieur et `stele-core@^1.1.1` |
| Contenu | Manifeste, licence MIT, README et sept fichiers TypeScript sous `src/` |

La [qualification du commit fusionné](https://github.com/progchris2/stele/actions/runs/50496819263) et la [vérification avant soumission](https://github.com/progchris2/stele/actions/runs/50497163763) ont réussi. Le [guide SQL](../packages/stele-database/README.md) couvre SQLite, PostgreSQL, MySQL et la reprise des fichiers SQLite existants.

## Vérifications réalisées

- `bun run test:persistence` a réussi sur les quatre moteurs, avec 158 tests dans 17 fichiers. Les [contrôles P1](qualification-persistance-p1-2026-12-19.md) et [P2](qualification-persistance-p2-2026-12-19.md) documentent les corrections antérieures.
- `bun run release:local` a vérifié la compilation, le lint, les consommateurs installés, la CLI et les audits. La suite générale compte 787 tests réussis et trois essais MongoDB ignorés sans serveur. Ces trois essais tournent dans la campagne dédiée. Les deux totaux se recouvrent.
- Les neuf empreintes du lot local ont été vérifiées. La reconstruction isolée des archives de Database, ORM, MongoDB et du CLI a produit des fichiers identiques octet par octet.
- `bun packages/create-stele/scripts/verify-extensions.ts database` a installé avec npm l’archive SQL locale et le Core public 1.1.1 sans remplacement de dépendances. Le projet généré a démarré sans connexion. Le [consommateur SQL](../packages/stele-database/tests/consumer.ts.txt) a ensuite vérifié les types, la disponibilité, les transactions et les repositories en mémoire.
- Le [générateur 1.2.0](../packages/create-stele/README.md#optional-packages-in-120) a été testé sur les six modèles. Le choix de l’ORM ajoute Database. Un projet mixte incluant aussi MongoDB et View a compilé et démarré avec les archives locales installées par npm, Bun et pnpm. La copie de test Bun utilise des `overrides` pour les dépendances locales Core et Database. Le projet généré conserve des plages npm ordinaires.
- Le mode `registry` a refusé la qualification du CLI sur le HTTP 404 de `stele-database`. La [qualification de livraison](../.github/workflows/release.yml) maintient ce contrôle avant la création du tag du CLI.

## Réglages GitHub vérifiés

Le 19 décembre, une relecture via l’API GitHub a confirmé les deux réglages suivants.

- La [règle des tags de livraison](https://github.com/progchris2/stele/settings/rules/29859427) est active. Elle interdit de déplacer ou de supprimer les tags `stele-database-v*`, `stele-orm-v*` et `stele-mongodb-v*`, en plus de ceux de Core, View et du CLI. Elle ne contient aucune exclusion ni dérogation.
- Les [environnements GitHub](https://github.com/progchris2/stele/settings/environments) `npm-stele-database`, `npm-stele-orm` et `npm-stele-mongodb` autorisent chacun uniquement la branche `main`. Aucune règle n’autorise un tag. Comme pour `npm-core`, l’option de contournement par les administrateurs est activée.

## Déroulement de la première publication

1. La [PR #14](https://github.com/progchris2/stele/pull/14) a intégré les sources dans `develop`. Après les contrôles de la CI, du plan de livraison et des pilotes, la PR #15 a livré Database seul depuis `main`.
2. Le nom était absent du registre. Le workflow a vérifié l’archive et a laissé la première soumission au propriétaire. La [soumission différée](https://docs.npmjs.com/staged-publishing/) a créé la réservation publique `0.0.0-stage`. Le propriétaire a ensuite approuvé `0.1.0`.
3. La vérification publique de Database permet de poursuivre la [préparation de l’ORM](preparation-stele-orm-0.1.0.md). MongoDB et le générateur restent à livrer séparément.
