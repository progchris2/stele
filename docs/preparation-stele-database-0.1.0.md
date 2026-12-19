# Première livraison de stele-database 0.1.0

**État du 19 décembre 2026 — candidat local et réglages GitHub vérifiés.** La première PR de livraison doit sélectionner uniquement `stele-database`. Les contrôles sur PR et l’autorisation du propriétaire restent à obtenir. Aucun tag, aucune release GitHub et aucune version npm n’ont été créés.

## Archive à contrôler

| Élément | Valeur |
| --- | --- |
| Tag prévu | `stele-database-v0.1.0` |
| Fichier local | `dist/candidates/stele-database-v0.1.0/stele-database-0.1.0.tgz` |
| SHA-256 local | `0859cb571f5d6b524780a50e9d098f6f099313bae4da65c9ece2f8282a55d476` |
| Prérequis | Bun 1.4.2 ou ultérieur et `stele-core@^1.1.1` |
| Contenu | Manifeste, licence MIT, README et sept fichiers TypeScript sous `src/` |

Cette empreinte identifie la répétition locale. Pour la soumission, utiliser l’archive reconstruite et validée par les workflows du commit fusionné, ainsi que l’empreinte de cette exécution. Le [guide SQL](../packages/stele-database/README.md) couvre SQLite, PostgreSQL, MySQL et la reprise des fichiers SQLite existants.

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

## Étapes restantes

Le contrôle en lecture seule du 19 décembre a trouvé Core 1.1.1, View 1.0.1 et create-stele 1.1.1 sur npm. Le registre ne connaissait aucun des trois noms de persistance. Le dépôt ne contenait aucun tag de livraison SQL. Vérifier de nouveau ces éléments le jour de la livraison.

1. Faire vérifier les sources via la PR de travail vers `develop`. Pour la PR de livraison vers `main`, utiliser la [sélection SQL seule](publication.md#préparer-une-release) et vérifier les résultats de la CI, des pilotes et de la qualification de livraison.
2. Si le nom est toujours absent sur npm, le workflow vérifie l’archive puis laisse la première soumission au propriétaire. Suivre la [procédure d’initialisation](publication.md#initialisation-dun-nouveau-nom) après autorisation. La [première soumission différée](https://docs.npmjs.com/staged-publishing/) rend immédiatement publique une version de réservation `0.0.0-stage`. L’approbation de la version 0.1.0 est distincte.
3. Vérifier la disponibilité de Database sur npm avant de sélectionner l’ORM. Pour MongoDB, qualifier séparément TLS avec authentification et la bascule entre primaires. Publier le CLI 1.2.0 seulement lorsque les trois paquets sont disponibles et que le [contrôle des extensions](../packages/create-stele/scripts/verify-extensions.ts) en mode `registry` réussit.
