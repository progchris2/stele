# Publication de create-stele 1.2.0

**19 décembre 2026 — [create-stele 1.2.0](https://www.npmjs.com/package/create-stele/v/1.2.0) publié.** [Database](preparation-stele-database-0.1.0.md), [ORM](preparation-stele-orm-0.1.0.md) et [MongoDB](preparation-stele-mongodb-0.1.0.md) sont disponibles sur npm en version 0.1.0. Les exemples de démarrage `demo` et `notes` du [README du paquet](../packages/create-stele/README.md) de l’archive publiée reprenaient les guides publics en 1.1.1. La sélection des extensions avec `--with` nécessite le CLI 1.2.0.

## Reproduire le contrôle de livraison

Depuis la racine du dépôt, avec Bun 1.4.2 et npm 12.0.1 pour cette campagne, exécuter les commandes suivantes.

```sh
bun install --frozen-lockfile
bun run test:persistence
bun run release:local
bun packages/create-stele/scripts/verify-extensions.ts registry
```

Le [contrôle](../packages/create-stele/scripts/verify-extensions.ts) installe le CLI depuis l’archive locale. Il génère quatre applications dans des dossiers séparés et installe leurs dépendances depuis npm sans modifier les manifestes. Il vérifie les plages de versions, le dépôt et les URL des archives Stele dans chaque `package-lock.json`. Les scripts d’installation sont désactivés et les dépendances homologues vérifiées strictement.

| Modèle | Option | Vérifications après le test de disponibilité et le typage |
| --- | --- | --- |
| `module` | `--with database` | Consommateur SQL avec transactions et repositories sur SQLite en mémoire |
| `module` | `--with orm` | Ajout automatique de Database, entités, relations et hooks sur SQLite |
| `base` | `--with mongodb` | Types, injection et sonde sans connexion ni dépendance SQL |
| `module` | `--with orm,mongodb,view` | Imports simultanés des quatre extensions |

Les quatre projets ont réussi avec Core 1.1.1, les extensions de persistance 0.1.0 et, pour le dernier, View 1.0.1. Les [tests du contrôle](../packages/create-stele/scripts/verify-extensions.test.ts) vérifient aussi le rejet des sources manquantes, locales ou étrangères et des versions incohérentes.

## Essais complémentaires sur les six modèles

Treize projets temporaires générés avec `--install` ont réussi leurs tests et leur typage sans serveur de base de données ni `overrides`. Les tests des modèles web incluent la compilation Vite. Les exemples de connexion, la présence du guide de migration et les versions installées ont été vérifiés selon les choix. Les projets utilisant l’ORM ont aussi exécuté `bun run stele-orm --help`.

| Modèle | Sélections testées | Installation | Projets |
| --- | --- | --- | ---: |
| `base` | Aucune, View, MongoDB, SQL avec MongoDB | npm | 4 |
| `module` | SQL seul, ORM | npm | 2 |
| `module` | ORM avec MongoDB et View | npm, Bun et pnpm | 3 |
| Twig, Inertia Vue, React et Svelte | ORM avec MongoDB, View déjà inclus | npm | 4 |

Pour le projet mixte, pnpm 11.22.0 a installé View 1.0.0, npm et Bun ont installé View 1.0.1. Les deux versions respectent `^1.0.0` et les imports ont réussi. Les trois gestionnaires ont installé Database, ORM et MongoDB en 0.1.0. Les applications générées démarrent sans connexion. Les essais sur les moteurs réels relèvent de la suite de persistance.

## Archive et livraison

- `dist/1.1.1/create-stele-1.2.0.tgz` contient 22 fichiers, dont le binaire exécutable. Taille compressée de 15 409 octets. SHA-256 `cfecd967e3860d9939fe22c62519ca3d6a90033c256547a90d67a5deff86bc53`.
- Les neuf empreintes de livraison concordent. La suite générale compte 793 réussites et trois tests MongoDB ignorés, couverts par la suite dédiée de 158 tests. Les décomptes se recoupent. Le mode `database` et la simulation hors ligne `npm stage publish --dry-run` ont réussi.
- Avant la livraison, le tag `create-stele-v1.2.0` était absent et la règle de protection active. L’environnement `npm-create-stele` autorisait uniquement la branche `main`. npm indiquait `latest` en 1.1.1 et aucune soumission en attente. La consultation du lien de publication npm exigeait une double authentification. La simulation ne valide pas ce lien.

## Vérification après publication

L’archive téléchargée depuis npm sous le tag `latest` correspond à celle de la [livraison GitHub](https://github.com/progchris2/stele/releases/tag/create-stele-v1.2.0) en taille et en SHA-256. Les contrôles ont couvert treize projets sur les six modèles, avec Bun, npm et pnpm, ainsi que la sélection interactive et un cycle de migrations SQLite. Les modifications ultérieures des guides du dépôt ne changent pas le README de cette archive.
