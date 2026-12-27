---
title: "Persistance"
description: "Choisissez SQL, l’ORM ou MongoDB pour une application Stele nouvelle ou existante et configurez la première connexion."
---

Utilisez SQL pour vos requêtes et transactions, ajoutez l’ORM pour manipuler des entités ou stockez des documents dans MongoDB. Une même application peut utiliser SQL et MongoDB.

## Choisir les paquets

Avec Bun 1.4.2 ou supérieur, lancez `bunx create-stele@1.3.0`. Après le choix du modèle, appuyez sur Espace pour sélectionner ou désélectionner chaque paquet, puis sur Entrée pour continuer. Laissez la sélection vide pour démarrer sans persistance.

| [Option du CLI](../cli/) | Paquet | Usage |
| --- | --- | --- |
| `--with database` | [stele-database 0.1.0](https://www.npmjs.com/package/stele-database/v/0.1.0) | Interroger SQLite, PostgreSQL ou MySQL avec un constructeur de requêtes typé et `Repository`. |
| `--with orm` | [stele-orm 0.1.0](https://www.npmjs.com/package/stele-orm/v/0.1.0) | Ajouter des entités, des relations et des migrations. Inclut Database. |
| `--with mongodb` | [stele-mongodb 0.1.0](https://www.npmjs.com/package/stele-mongodb/v/0.1.0) | Accéder aux collections et utiliser un `MongoRepository` typé. |

## Créer un projet

Cet exemple installe les trois paquets et [Stele View](../view/). Sur `base`, `module` et `hexagonal`, `--with view` conserve vos routes et vous laisse choisir le moteur de rendu. Twig et les trois modèles Inertia incluent déjà View.

```bash
bunx create-stele@1.3.0 inventory --template module --with orm,mongodb,view --package-manager bun --install
cd inventory
bun run typecheck
bun test
bun run dev
```

Ouvrez [la route Hello](http://127.0.0.1:4444/hello/Stele). L’application démarre sans serveur de base de données. Le générateur utilise la plage `^0.1.0` pour chaque paquet de persistance. Il ajoute les dépendances, les instructions dans `README.md` et les paramètres d’exemple dans `.env.example`. Vous choisissez quand établir la connexion.

## Équiper une application existante

Conservez une seule copie de Core et versionnez le fichier de verrouillage mis à jour. Choisissez la commande SQL adaptée à votre projet. Vous pouvez installer MongoDB seul ou en complément de chaque option.

| Configuration | Commande |
| --- | --- |
| SQL | `bun add stele-core@^1.2.0 stele-database@0.1.0` |
| SQL avec ORM | `bun add stele-core@^1.2.0 stele-database@0.1.0 stele-orm@0.1.0` |
| MongoDB | `bun add stele-core@^1.2.0 stele-mongodb@0.1.0` |

## Configurer les connexions

Définissez uniquement les variables utiles à votre application dans son environnement local. Conservez les identifiants réels hors du dépôt.

```sh
DATABASE_URL=sqlite://./app.sqlite
MONGODB_URL=mongodb://127.0.0.1:27017/stele
```

- **SQL** — Injectez `DatabaseService` dans votre service et ajoutez `DatabaseProbe` pour contrôler la disponibilité. Commencez par [l’exemple SQLite en mémoire](https://github.com/progchris2/stele/tree/main/packages/stele-database#inject-the-service).
- **ORM** — Déclarez les colonnes et les relations dans des propriétés statiques de classe, sans décorateurs. Utilisez `EntityRepository` pour lire et écrire les entités. Renseignez les entités, le dialecte et le répertoire des migrations dans `stele-orm.config.ts`. Relisez le SQL généré et lancez `bun run stele-orm migration:status` avant d’appliquer les [migrations](https://github.com/progchris2/stele/tree/main/packages/stele-orm).
- **MongoDB** — Incluez le nom de la base dans l’URL. Injectez `MongoService` et vérifiez la connexion avec `MongoProbe`. Les [transactions](https://github.com/progchris2/stele/tree/main/packages/stele-mongodb) nécessitent un jeu de réplicas ou un cluster partitionné. Les transactions SQL et MongoDB sont indépendantes.

## Autres adaptateurs

Pour utiliser un client tel que Prisma, implémentez le [port du dépôt](../patterns/) dans un service applicatif. Convertissez les lignes en objets métier et gérez la connexion dans le cycle de vie du service. Confiez les migrations de chaque table à un seul outil. Le générateur Stele configure uniquement les adaptateurs décrits plus haut.
