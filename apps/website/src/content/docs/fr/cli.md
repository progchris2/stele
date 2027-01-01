---
title: "Référence du CLI"
description: "Créez une API, un carnet Twig ou un agenda Inertia avec create-stele 1.3.0."
---

Lancez `bunx create-stele@1.3.0` pour répondre aux questions interactives. Pour automatiser la création, indiquez le nom du projet, le modèle, le gestionnaire de paquets et le choix d’installation.

```bash
bunx create-stele@1.3.0 starter --template base --package-manager bun --no-install
cd starter
bun install
```

## Paquets facultatifs

L’ORM inclut Database. Associez-le à MongoDB et View dans un nouveau projet. Consultez le [guide de persistance](../persistence/) pour configurer les connexions.

```bash
bunx create-stele@1.3.0 inventory --template module --with orm,mongodb,view --package-manager bun --install
```

## Options

| Argument | Effet |
| --- | --- |
| `project` | Nouveau dossier de 1 à 64 caractères, lettres minuscules, chiffres et tirets internes |
| `--template base` | Application, sondes HTTP, gestion des signaux et tests |
| `--template module` | Ajoute HelloModule, routes, contrôleur et service |
| `--template hexagonal` | API utilisateurs avec ports, adaptateurs et tests |
| `--template twig` | Carnet Twig avec compteur Web Component |
| `--template inertia-vue` | Agenda Inertia avec Vue 3 |
| `--template inertia-react` | Agenda Inertia avec React 19 |
| `--template inertia-svelte` | Agenda Inertia avec Svelte 5 |
| `--with` | Choisissez `database`, `orm`, `mongodb` ou `view`. Répétez l’option ou séparez les noms par des virgules |
| `--package-manager` | Sélectionne `bun`, `npm` ou `pnpm` pour installer les dépendances |
| `--install` / `--no-install` | Installe immédiatement ou génère uniquement les fichiers |
| `--help` / `-h` | Affiche l’aide sans créer de dossier |
| `--version` / `-v` | Affiche la version du générateur |

Utilisez les deux dernières options seules. Bun exécute le CLI et l’application quel que soit le gestionnaire choisi. Le CLI refuse les dossiers existants. Si l’installation échoue, conservez les fichiers, vérifiez l’accès au registre et relancez l’installation dans le projet.

## Projets API (base et module)

Le point d’entrée `main.ts` démarre `src/Application.ts` et gère l’arrêt. Le modèle module ajoute `src/modules/hello/`. Les commandes d’inspection utilisent `inspect.ts`.

```bash
bun run typecheck
bun test
bun run routes
bun run openapi > openapi.json
bun run dev
```

Le générateur et le cœur ont des versions indépendantes. La mise à jour du générateur laisse les applications existantes intactes. Pour les faire évoluer, suivez le [guide de migration](../migration/).

## API hexagonale

Créez un projet avec [create-stele 1.3.0](https://www.npmjs.com/package/create-stele/v/1.3.0) depuis un dossier où `people` n’existe pas encore. Le modèle utilise [Core 1.2.0](../services/) et un dépôt en mémoire par défaut.

```sh
bunx create-stele@1.3.0 people --template hexagonal --package-manager bun --install
cd people
bun run typecheck
bun test
bun run dev
```

Créez un utilisateur avec `curl -i http://127.0.0.1:4444/users -H 'Content-Type: application/json' -d '{"username":"Ada"}'`. Envoyez ensuite une requête GET au chemin de l’en-tête `Location`. Les deux réponses désignent le même utilisateur et portent des identifiants de requête différents.

Le domaine et les cas d’utilisation ne dépendent pas de Stele. Le cas d’utilisation de création reçoit un générateur d’identifiants transitoire à chaque requête. Le contrôleur reçoit l’identifiant de la requête via une factory qui utilise `HttpContext`.

### Exécuter un cas d’utilisation sans serveur

Depuis `people`, lancez cet exemple dans un autre terminal. Il crée son propre dépôt en mémoire et affiche `ada`. Le serveur ne verra pas cet utilisateur.

```sh
bun -e '
import { CreateUser } from "./src/application/use-cases/CreateUser";
import { InMemoryUserRepository } from "./src/infrastructure/persistence/InMemoryUserRepository";
const users = new InMemoryUserRepository();
const create = new CreateUser(users, { next: () => "u1" });
const user = await create.execute("Ada");
console.log((await users.findById(user.id))?.username);
'
```

Pour suivre le même parcours en HTTP, ouvrez ces fichiers sous `src/` :

1. `infrastructure/http/UserController.ts` transmet le nom validé à `CreateUser.execute`.
2. `application/use-cases/CreateUser.ts` demande un identifiant au générateur et construit un `User`. Dans `domain/entities/User.ts`, le constructeur vérifie le nom et le convertit en minuscules.
3. `domain/ports/UserRepository.ts` définit le contrat du dépôt. Si `insert` renvoie `false`, le cas d’utilisation lève `UsernameTaken` et le contrôleur répond `409`.

Pour changer la règle de nommage, modifiez `User` puis lancez `bun test tests/users.test.ts`. Pour conserver les utilisateurs au redémarrage, gardez le même cas d’utilisation et [branchez l’ORM sur SQLite](../persistence/#orm-et-sqlite).

### Stockage du modèle hexagonal

Ajoutez `--with` à la commande de génération. Le CLI configure les adaptateurs dans `src/bootstrap/persistence.ts`. Redémarrez après avoir modifié `.env`.

| Sélection | Adaptateur généré | Premier démarrage |
| --- | --- | --- |
| Sans paquet de persistance | `InMemoryUserRepository` | Les utilisateurs disparaissent au redémarrage |
| `--with database` | `SqlUserRepository` | Applique `migrations/001_users.sql` sur SQLite |
| `--with orm` | `OrmUserRepository` et `UserEntity` | Applique la migration ORM initiale sur SQLite |
| `--with mongodb` | `MongoUserRepository` | Exige `MONGODB_URL` avec le nom de la base et crée un index unique sur le nom d’utilisateur |

SQL utilise `sqlite://./app.sqlite` par défaut. Pour PostgreSQL ou MySQL, configurez `DATABASE_URL` avec une base vide dédiée. Les projets ORM incluent les migrations des trois dialectes. Relisez et appliquez explicitement les migrations suivantes.

Avec `--with orm,mongodb`, le projet démarre avec ORM. Pour passer à MongoDB, définissez `PERSISTENCE_DRIVER=mongodb` et configurez `MONGODB_URL`. Seul le pilote actif se connecte. L’ordre par défaut est `orm`, puis `database`, puis `mongodb`. ORM installe automatiquement Database. Demandez explicitement `--with database,orm` pour générer les deux adaptateurs SQL avec le même schéma ORM. Changer de pilote ne transfère pas les données.

Les tests unitaires et HTTP utilisent la mémoire. Les tests d’intégration utilisent par défaut des fichiers SQLite temporaires. Réservez `STELE_TEST_DATABASE_URL` et `STELE_TEST_MONGODB_URL` à des bases jetables. Lancez `bun test tests/persistence.test.ts` pour vérifier les insertions concurrentes et la persistance après redémarrage.

## Générer des composants avec stele

Core 1.2.0 fournit la commande `stele`. Lancez-la sans installation globale dans un projet Core, y compris un projet créé avec `create-stele@1.3.0`. Pour une installation autonome, utilisez [@progchris/stele-cli 0.1.0](https://www.npmjs.com/package/@progchris/stele-cli/v/0.1.0). La première commande affiche les ajouts sans écrire de fichiers. La deuxième ajoute le contrôleur, le groupe de routes et la route `GET /book`.

```sh
bun run stele co Book --register --dry-run
bun run stele generate controller Book --register
bun run routes
bun run typecheck
```

Pour créer uniquement le contrôleur, lancez `bun run stele co Book`. Vous pouvez relancer cette commande avec `--register` si le fichier est resté identique. Un fichier différent bloque la génération.

| Alias | Template |
| --- | --- |
| `co` | `controller` |
| `se` | `service` |
| `mo` | `module` |
| `en` | `entity` |
| `re` | `repository` |
| `uc` | `use-case` |
| `po` | `port` |
| `ad` | `adapter` |
| `mi` | `middleware` |
| `gu` | `guard` |

Avec `--register`, le CLI utilise TypeScript pour modifier les listes de composants du projet. Dans un projet modulaire, il crée ou réutilise le module du même nom. Dans les autres architectures, les gardes et les middlewares sont enregistrés sur l’application. La garde officielle refuse les requêtes tant que vous n’avez pas adapté `allows()`.

Les cas d’utilisation sont enregistrés avec la portée `request`. Lancez `bun run stele po Clock` puis `bun run stele ad Clock --register` pour connecter un adaptateur singleton à un port typé. Les entités du domaine et les nouveaux types de templates locaux se génèrent sans `--register`.

### Configurer les générateurs

`create-stele` 1.3.0 écrit `stele.config.ts` dans chaque projet. Le CLI charge ce fichier TypeScript, y compris pendant une prévisualisation. Utilisez un projet de confiance. Avec Core 1.2.0, vous pouvez passer cet objet à la fonction `defineConfig` de `stele-core/cli` pour vérifier les types.

```ts
export default {
  architecture: "hexagonal",
  persistence: "orm",
  drivers: ["orm", "mongodb"],
  templates: "./.stele/templates",
} as const;
```

| Architecture | Fichier produit par `stele co Book` |
| --- | --- |
| `base` et modèles web | `src/controllers/BookController.ts` |
| `module` | `src/modules/book/book.controller.ts` |
| `hexagonal` | `src/infrastructure/http/BookController.ts` |

`persistence` détermine le dépôt que `stele re Book` génère pour `memory`, `database`, `orm` ou `mongodb`. Dans le modèle hexagonal, `PERSISTENCE_DRIVER` choisit le pilote actif au démarrage. Avec l’ORM, `--register` ajoute aussi l’entité de persistance à la liste de `stele-orm.config.ts` si ce fichier existe. Relisez le modèle, générez la migration et vérifiez le SQL avant de l’appliquer.

### Générer une ressource CRUD

Depuis la racine du projet, utilisez Core 1.2.0. `res` est le raccourci de `generate resource`. Le modèle hexagonal contient déjà un exemple `User`. Une nouvelle génération de `User` s’arrête avant toute écriture. Essayez avec `Product`.

```sh
bun run stele generate resource Product --fields "name:string,price:number,active:boolean" --register --dry-run
bun run stele res Product --fields "name:string,price:number,active:boolean" --register
bun run typecheck
bun test tests/product.test.ts
bun run routes
```

Sans `--register`, le CLI écrit la ressource et ses tests isolés. Ajoutez cette option pour raccorder les routes et les providers. Le modèle de base génère un service. Le modèle modulaire regroupe les fichiers dans `src/modules/product`. Le modèle hexagonal sépare l’entité du domaine, le port de persistance, les cinq cas d’utilisation et les adaptateurs. Les routes générées n’ajoutent aucune règle d’accès propre à la ressource. Vérifiez les autorisations avant de les exposer.

| Requête | Résultat en cas de succès |
| --- | --- |
| `POST /products` | 201, enregistrement créé et en-tête `Location` |
| `GET /products?page=1&perPage=20` | 200 avec `data`, `total`, `page`, `perPage` et `lastPage` |
| `GET /products/{id}` | 200, enregistrement demandé |
| `PUT /products/{id}` | 200, remplacement de tous les champs |
| `DELETE /products/{id}` | 204, sans corps |

Le serveur génère un UUID. Le champ par défaut est `name:string`. Tous les champs déclarés sont obligatoires. Les clés supplémentaires sont refusées. Les chaînes acceptent jusqu’à 255 caractères, les nombres doivent être finis et les booléens sont des booléens JSON. Une entrée invalide donne 400 et une ressource introuvable donne 404. La première page porte le numéro 1 et chaque page contient au plus 100 éléments. Vérifiez les schémas avec `bun run openapi`.

Pour réutiliser cette définition, enregistrez le JSON suivant dans `schemas/product.json` puis remplacez `--fields "…"` par `--schema ./schemas/product.json`. Les deux options sont exclusives.

```json
{
  "fields": {
    "name": "string",
    "price": "number",
    "active": "boolean"
  }
}
```

Dans `stele.config.ts`, `drivers` conserve les choix explicites de `--with` et `persistence` désigne le pilote par défaut. La ressource suit `PERSISTENCE_DRIVER` au démarrage. Avec `--persistence orm`, vous générez uniquement l’adaptateur ORM et imposez ce pilote à la ressource. L’adaptateur en mémoire reste disponible pour les tests. La dépendance implicite de l’ORM à Database ne génère pas de second adaptateur SQL.

#### Générer les migrations avec une ressource

`--register` génère les migrations hors ligne pour les adaptateurs sélectionnés. Relisez-les avant de les appliquer sur une base dédiée. `--dry-run` affiche les fichiers prévus sans modifier le projet. Sans `--register`, le CLI génère uniquement la ressource et ses tests.

- Utilisez `--register --no-migration` pour enregistrer la ressource et son entité ORM sans générer de migration. La prochaine migration ORM inclura les changements d’entités en attente.
- Par défaut, la génération SQL cible le dialecte configuré. Le projet initial utilise `DATABASE_URL` et choisit SQLite si la variable est absente. Ajoutez `--register --all-dialects` pour générer les migrations SQLite, PostgreSQL et MySQL ensemble, par exemple si vous développez avec SQLite et déployez sur PostgreSQL.
- Si vous sélectionnez SQL et ORM, les deux adaptateurs partagent une migration ORM par dialecte. MongoDB reçoit son propre script si vous le sélectionnez. Le stockage en mémoire ne nécessite aucune migration.

| Adaptateur | Fichiers générés pour Product | Application après relecture |
| --- | --- | --- |
| ORM | Un dossier numéroté avec `up.sql`, `down.sql` et `schema.json`, par exemple `migrations/postgres/000002_create_products/` | `bun run stele migration:up --persistence orm` |
| Database sans ORM | `migrations/<dialecte>/create_products.sql`, un plan JSON numéroté dans `versions/` et le script autonome | `bun run stele migration:up --persistence database` |
| MongoDB | Un plan JSON numéroté dans `migrations/mongodb/versions/` avec le nom de la collection, son validateur strict `$jsonSchema` et l’opération inverse | `bun run stele migration:up --persistence mongodb` avant la première insertion |

Le CLI charge le paquet `stele-orm` installé dans le projet, `stele-orm.config.ts` et les modules des entités, y compris en prévisualisation. Évitez les effets de bord dans ces modules. L’ORM compare **toutes les entités enregistrées** au dernier schéma de chaque dialecte. Relisez l’ensemble des changements. Traitez tout fichier `schema.pending.json` avant de générer la migration suivante.

#### Générer les migrations après modification des entités

Après avoir modifié un champ persistant, prévisualisez les changements depuis la racine du projet. La génération compare le code à la dernière version sur disque, sans connexion à la base. Elle conserve les versions précédentes et ne crée aucun fichier si le schéma est inchangé.

```sh
bun run stele migration:generate --dry-run
bun run stele migration:generate add_stock
```

Omettez le nom pour obtenir un nom automatique comme `update_products`. Utilisez `--persistence mongodb` pour cibler un pilote ou `--all` pour tous les pilotes configurés. Si vous ciblez SQL, ajoutez `--all-dialects` pour préparer SQLite, PostgreSQL et MySQL ensemble.

- **ORM** utilise les entités enregistrées dans `stele-orm.config.ts`. Par exemple, ajoutez `stock: Column.integer().nullable()` à `ProductEntity.columns`. Une ressource partagée par ORM et Database utilise cette définition pour SQL.
- **SQL direct et MongoDB** utilisent le type exporté `ProductFields` de la ressource enregistrée. Par exemple, ajoutez `stock?: number`. SQL ajoute une colonne nullable. MongoDB modifie le validateur de collection et conserve le précédent pour l’annulation. MongoDB distingue un champ facultatif (`?`) d’un champ qui accepte `null` (`| null`).
- **Entités personnalisées**. Pour déclarer explicitement la correspondance, ajoutez cette option dans `stele.config.ts` en indiquant les pilotes concernés.

```ts
export default {
  mappings: [{
    source: "src/Inventory.ts",
    entity: "Stock",
    table: "stocks",
    drivers: ["database", "mongodb"],
    columns: { quantity: "stock_count" },
  }],
} as const;
```

La correspondance explicite est prioritaire pour le pilote et la table indiqués. Utilisez une classe, une interface ou un type objet exporté avec des propriétés publiques simples de type `string`, `number` ou `boolean`. L’identifiant est une chaîne (`id` en SQL, `_id` dans MongoDB). Le CLI analyse ces fichiers sans les importer. Adaptez séparément le code applicatif et les données. Retirer une correspondance ne supprime aucune table ou collection.

Relisez chaque version avant de l’appliquer. Un renommage, une suppression, un changement de type ou un champ obligatoire sans valeur par défaut adaptée peuvent bloquer la génération suivante et `migration:up`.

#### Valider une migration en attente

`migration:review` liste les fichiers en attente et numérote les points à valider. Relisez les fichiers et complétez **les deux sens de la migration** avant la première validation. Pour parcourir la liste dans le terminal, lancez `bun run stele migration:review --interactive`. Saisissez un ou plusieurs numéros séparés par des virgules, tapez `all` pour valider la version affichée ou appuyez sur Entrée pour la passer.

```sh
bun run stele migration:review --all
bun run stele migration:review 000003_update_products --approve --dry-run
bun run stele migration:review 000003_update_products --approve --item 1
bun run stele migration:review 000003_update_products --approve
```

Remplacez le nom de l’exemple par la version complète de votre pilote. Ciblez un pilote avec `--persistence`. Avec `--all` ou `--all-dialects`, la validation explicite couvre toutes les versions en attente portant **exactement ce nom** dans les historiques sélectionnés. Tous les contrôles doivent réussir avant l’écriture des fichiers. Pour valider un seul point avec `--item`, ciblez un seul historique.

- **SQL direct** utilise le plan JSON numéroté dans `migrations/<dialecte>/versions/`. Remplacez les commentaires dans `up.sql` et `down.sql` par des instructions `ALTER TABLE` portant chacune sur une colonne. Par exemple, associez `RENAME COLUMN "name" TO "title"` à `RENAME COLUMN "title" TO "name"` sur la même table.
- **MongoDB** compare le nouveau validateur au schéma proposé et le validateur de retour au précédent. Prévoyez séparément la conversion des données. Le CLI contrôle les documents existants lors de l’application ou de l’annulation.
- **ORM** compare `schema.pending.json` aux entités enregistrées. Complétez `up.sql` et `down.sql`. La validation finale retire les commentaires de révision générés et renomme le schéma en `schema.json`. Conservez le fichier en attente jusque-là.

Le contrôle hors ligne suit les opérations prises en charge sur les tables, colonnes et index dans les deux sens. Il ne garantit ni la conservation des données ni la compatibilité des scripts personnalisés avec le moteur. Utilisez les outils natifs de l’ORM pour les opérations SQL non reconnues. Par défaut, la revue se déroule hors ligne. Vérifiez la cible avec `migration:status` avant l’application.

La numérotation des points reste stable. Les décisions partielles sont conservées dans le plan JSON de la ressource ou dans le fichier ORM `review.pending.json`. Une modification du contenu vérifié invalide les décisions précédentes. Les points restants bloquent la génération suivante et l’application de cette version. La validation finale efface l’état de la revue.

#### Simuler une migration

Testez les migrations en attente de validation sur des bases temporaires. Complétez d’abord les deux sens du SQL. Pour tester une version précise, même déjà validée, indiquez son nom complet. En l’absence de revue en attente, le CLI teste la dernière version de chaque historique sélectionné.

```sh
bun run stele migration:review --simulate
bun run stele migration:review 000003_update_products --simulate --persistence orm
bun run stele migration:review --simulate --all --all-dialects
bun run stele migration:review 000003_update_products --simulate --approve
```

Stele rejoue les migrations précédentes, insère les données de test puis exécute **up → down → up**. Il compare les colonnes et les index réels ou les validateurs MongoDB au schéma attendu, vérifie le retour au schéma initial et compare les deux applications. Un échec bloque la validation. Une simulation seule conserve les décisions existantes. Avec `--dry-run`, la simulation demandée s’exécute sans modifier les fichiers du projet.

SQLite utilise un fichier temporaire. Par défaut, PostgreSQL, MySQL et MongoDB utilisent des conteneurs Docker jetables accessibles sur l’interface locale. Pour utiliser des serveurs de test dédiés, définissez `STELE_SIMULATION_POSTGRES_URL`, `STELE_SIMULATION_MYSQL_URL` ou `STELE_SIMULATION_MONGODB_URL`. Chaque connexion doit permettre de créer et de supprimer une nouvelle base au nom aléatoire. Stele la supprime après un succès ou un échec. Conservez les identifiants hors du dépôt. Les URL de l’application ne servent jamais de cibles de simulation.

Ajoutez cette option dans `stele.config.ts` pour imposer une simulation réussie à chaque validation, y compris partielle ou interactive. Les deux paramètres sont facultatifs. Vous pouvez aussi définir les URL de test sous `simulation.servers` avec les clés `postgres`, `mysql` et `mongodb`. Elles sont prioritaires sur les variables d’environnement correspondantes.

```ts
export default {
  drivers: ["database"],
  simulation: {
    required: true,
    fixtures: "tests/migration-fixtures.json",
  },
} as const;
```

Par défaut, Stele génère deux enregistrements synthétiques par table ou collection existante. Chaque entrée du fichier JSON remplace ces données. Utilisez les noms physiques du **schéma précédent**. Une entrée propre à un pilote comme `mongodb.products` est prioritaire sur `products`. Un tableau vide laisse la table vide.

```json
{
  "products": [{ "id": "p1", "name": "Livre" }],
  "mongodb.products": [{ "_id": "p1", "name": "Livre" }]
}
```

Utilisez des données de test représentatives et non sensibles. Les contrôles portent sur les opérations SQL et les validateurs pris en charge. Ils ne garantissent pas la compatibilité de tous les enregistrements de production.

#### Tester avec un échantillon de données existantes

Ajoutez `--sample N` pour tester une modification avec au plus N lignes par table ou collection existante concernée. Choisissez un entier entre 1 et 10 000. Configurez une source dédiée en lecture seule conforme au **schéma précédent** avec `STELE_SAMPLE_SQLITE_URL`, `STELE_SAMPLE_POSTGRES_URL`, `STELE_SAMPLE_MYSQL_URL` ou `STELE_SAMPLE_MONGODB_URL` selon le moteur. Avec `--all-dialects`, configurez les trois sources SQL.

```sh
STELE_SAMPLE_SQLITE_URL=sqlite://./sample.sqlite bun run stele migration:review --simulate --sample 100
bun run stele migration:review --simulate --sample 50 --persistence orm --sample-from-app
```

Seule l’option `--sample-from-app` sélectionne la source de l’application via `DATABASE_URL` ou `MONGODB_URL`. Privilégiez un compte dédié en lecture seule. Stele détecte les fichiers identiques et les adresses de serveur pointant sur la même base, dans la limite des alias réseau qu’il reconnaît. Le serveur temporaire se configure séparément. Rendre la simulation obligatoire n’active jamais l’échantillonnage.

Utilisez les noms physiques dans `stele.config.ts`. Les entrées de `sources` sont prioritaires sur les variables d’environnement. Par défaut, la règle `auto` génère des valeurs de remplacement. Vous pouvez choisir une règle par champ. Pour MongoDB, déclarez explicitement les liens vers un champ `_id` de type chaîne.

```ts
export default {
  drivers: ["database", "mongodb"],
  simulation: {
    sampling: {
      sources: { sqlite: "sqlite://./sample.sqlite" },
      rules: {
        users: {
          id: "uuid",
          email: "email",
          username: "username",
          phone: "phone",
          password: "redact",
          birthDate: "shift-date",
        },
      },
      references: { "books.owner": "users._id" },
    },
  },
} as const;
```

Stele lit les champs connus parmi les `min(10000, max(128, 4 × N))` premiers enregistrements. Dans cette fenêtre, il privilégie les champs modifiés, les valeurs nulles ou absentes, les longueurs et les nombres extrêmes. Il récupère aussi jusqu’à 10 000 lignes liées par clé primaire sur 64 niveaux maximum, selon les clés étrangères SQL, les métadonnées ORM ou les références MongoDB. L’échantillon remplace les données de test des objets concernés. Les autres conservent leurs données de test habituelles.

Stele transforme les valeurs en mémoire avant de remplir la base temporaire. Il conserve les valeurs nulles, les champs absents, la longueur des chaînes ordinaires et les égalités entre clés. Le CLI affiche les compteurs. Chaque simulation renouvelle les substitutions. Traitez le résultat comme des données pseudonymisées. Les relations, les longueurs et les champs à peu de valeurs possibles peuvent encore identifier une personne. Une source vide, une simple création, une valeur non prise en charge ou une référence introuvable bloque la simulation avec échantillon et toute validation associée.

#### Générer un rapport de simulation

Ajoutez `--report` à `--simulate` pour produire un rapport HTML autonome et un fichier JSON versionné. Ajoutez `--sample` pour inclure les statistiques de pseudonymisation. La génération du rapport seule n’active aucune lecture des données sources.

```sh
bun run stele migration:review --simulate --report
bun run stele migration:review --simulate --sample 100 --report --persistence orm
bun run stele migration:review --simulate --all --all-dialects --report --report-dir artifacts/migrations
```

Ouvrez `.stele/reports/migrations/latest/report.html` ou lisez `latest/report.json` en intégration continue. Chaque exécution conserve également une archive horodatée. Utilisez `--report-dir` pour choisir un autre dossier dans le projet. Stele exclut les fichiers générés de Git par défaut. Avec `--dry-run`, le rapport explicitement demandé est écrit et les fichiers de validation restent inchangés.

Le rapport regroupe les résultats par moteur. Dépliez une migration pour consulter la durée de chaque étape, les changements proposés du schéma SQL ou des validateurs MongoDB, les vérifications et le nettoyage. Pour chaque objet, le rapport distingue les lignes candidates, sélectionnées, liées et insérées. Le détail par champ recense les règles appliquées, les valeurs nulles, les champs absents et les répétitions de valeurs non nulles. Pour chaque relation, il indique le nombre de clés distinctes référencées et les clés introuvables lors de l’échantillonnage.

Avec `--report`, le CLI poursuit les simulations sélectionnées après un échec. Il produit un rapport consolidé, renvoie un code de sortie non nul et n’enregistre aucune approbation si une simulation échoue. Un échec d’écriture du rapport bloque également l’approbation. En l’absence de simulation, Stele laisse `latest` inchangé sauf si vous demandez une comparaison, une liste ou une opération de maintenance. Avec `--compare`, les moteurs absents figurent dans le rapport. Un rapport sans simulation ne peut pas servir de référence.

Le format JSON porte la mention `schemaVersion: 1`. Consultez `status`, `summary` et `engines` pour le bilan global, puis `simulations` pour chaque historique. Les compteurs additionnent les simulations, y compris les essais sur plusieurs moteurs. Les rapports contiennent les noms du schéma et des statistiques agrégées. Ils excluent les valeurs d’origine ou pseudonymisées, le texte SQL, les messages bruts des pilotes et les paramètres de connexion. Limitez l’accès aux rapports et définissez une durée de conservation des archives.

#### Comparer les rapports de simulation

Lancez une première simulation pour créer une référence, puis comparez les mêmes pilotes, moteurs et versions. Le dernier exemple suppose que vous avez enregistré une référence de confiance dans `baseline/report.json`.

```sh
bun run stele migration:review --simulate --report
bun run stele migration:review --simulate --report --compare
bun run stele migration:review --simulate --report --compare ./baseline/report.json --strict
```

Stele choisit en priorité le fichier JSON fourni à `--compare`, puis `simulation.comparison.baseline`, puis `.stele/baselines/migrations/current.json` s’il existe. À défaut, il lit le précédent `latest/report.json` dans le dossier de rapports choisi. Seul `latest` change après chaque rapport, même après un blocage. Les chemins sont relatifs au projet. Une référence sélectionnée absente ou invalide arrête la commande avant la simulation.

```ts
export default {
  drivers: ["orm"],
  simulation: {
    comparison: {
      baseline: "baseline/report.json",
      durationIncreasePercent: 25,
      maskingCoverageDecreasePercent: 5,
      volumeChangePercent: 20,
      maxUnresolvedReferences: 0,
      severity: { schema: "critical" },
      engines: {
        postgres: { durationIncreasePercent: 15 },
      },
    },
  },
} as const;
```

Définissez les seuils et `severity` au niveau du projet ou sous `engines.sqlite`, `engines.postgres`, `engines.mysql` ou `engines.mongodb`. Les réglages du moteur sont prioritaires pour chaque paramètre. Cet exemple reprend les seuils par défaut, rend les différences de schéma critiques et abaisse le seuil de durée pour PostgreSQL.

| Niveau par défaut | Règles |
| --- | --- |
| `critical` | `failure` pour un nouvel échec, `cleanup` pour un nettoyage absent ou en échec, `references` pour une hausse dépassant la limite de clés introuvables, `missingEngine` pour un couple pilote et moteur absent |
| `warning` | `missingMigration`, `schema` (validateurs MongoDB compris), `duration`, `masking`, `volume`, `conditions` |
| `info` | Nouvelle simulation ou retour au succès |

Stele exige une correspondance exacte du pilote, du moteur et de la version. Un changement de périmètre peut donc signaler des simulations absentes. Une hausse de durée supérieure à 25 % déclenche un avertissement. Stele ignore les écarts de temps après un échec, une durée de référence nulle, un changement de paramètres d’échantillonnage, de source des données de test ou d’utilisation de conteneurs, ou une variation de volume supérieure à 20 %. La couverture de pseudonymisation mesure la part des valeurs présentes et non nulles masquées dans les lignes échantillonnées et liées. Une baisse supérieure à 5 points ou la perte de cette mesure déclenche un avertissement.

Le rapport HTML présente les indicateurs côte à côte. Dans le JSON, `comparison` contient l’identifiant de référence, les compteurs, les mesures, les constats et la décision `blocked`. Un constat critique bloque l’approbation et entraîne un code de sortie non nul. Avec `--strict`, les avertissements sont aussi bloquants. Un échec de simulation bloque toujours l’approbation, quelle que soit la gravité configurée. Le rapport est conservé.

#### Mettre à jour la référence de simulation

Utilisez `--update-baseline` pour faire de la simulation actuelle la référence des prochaines comparaisons. Prévisualisez les changements, confirmez la mise à jour, puis utilisez `--compare` en intégration continue. Le dernier exemple met à jour tous les dialectes SQL d’un projet utilisant l’ORM.

```sh
bun run stele migration:review --simulate --report --update-baseline --dry-run
bun run stele migration:review --simulate --report --update-baseline
bun run stele migration:review --simulate --report --compare --strict
bun run stele migration:review --simulate --report --persistence orm --all-dialects --update-baseline --yes
```

Par défaut, Stele utilise `.stele/baselines/migrations/current.json`. Définissez `simulation.comparison.baseline` dans `stele.config.ts` pour choisir un autre fichier JSON du projet en lecture et en écriture. Chaque mise à jour confirmée crée une copie horodatée dans le dossier voisin `history/`. Vous pouvez versionner ces fichiers avec Git. La décision consigne les identifiants de la simulation et de la référence précédente, les cibles, les écarts, la confirmation et le motif éventuel. Évitez les secrets et les données personnelles dans `--reason`.

- Stele remplace uniquement les combinaisons de pilote, moteur et version simulées. Les entrées SQL direct, ORM et MongoDB conservent leurs propres paramètres d’échantillonnage. Une comparaison ciblée ignore les autres entrées du fichier consolidé. Utilisez `--all` pour vérifier tous les pilotes et `--all-dialects` pour tous les dialectes SQL.
- Stele contrôle la référence active avant de la remplacer, même sans `--compare`. Un fichier explicite `--compare autre.json` ajoute un second contrôle sans changer la destination. Les deux contrôles doivent réussir. Pour créer la première référence, utilisez `--update-baseline` seul.
- Un constat critique bloque la mise à jour. Avec `--strict`, les avertissements sont aussi bloquants. Pour un changement volontaire, ajoutez `--force --reason "Ajout volontaire de deux index"` à la commande de mise à jour. Cette exception concerne uniquement la référence. Elle ne permet jamais de contourner un contrôle d’approbation ou un échec de simulation.
- `--yes` confirme la mise à jour en mode automatisé. Un refus annule à la fois la mise à jour et les approbations en attente dans la commande. Avec `--dry-run`, seuls les rapports de simulation sont écrits.

#### Consulter les références de simulation

Utilisez `--list-baselines` pour consulter le dossier local `history/` voisin de la référence active. Stele lit la configuration du projet et les fichiers de migration sans se connecter à une base ni écrire de rapport. Vous pouvez reprendre un identifiant complet du tableau avec `--restore-baseline`.

```sh
bun run stele migration:review --list-baselines
bun run stele migration:review --list-baselines --all --all-dialects --verbose
bun run stele migration:review --list-baselines --persistence mongodb --json --limit 10 --offset 10
bun run stele migration:review --simulate --report --list-baselines
```

Par défaut, Stele sélectionne le pilote actif et son moteur actuel. Utilisez `--persistence`, `--all`, `--all-dialects` ou une version de migration pour adapter le périmètre. Chaque ligne représente une archive consolidée contenant au moins une cible correspondante, y compris les cibles conservées. Stele filtre les résultats avant la pagination et présente les plus récents en premier. Par défaut, `--limit` vaut 10 et `--offset` commence à 0.

- **Statut**. Stele distingue la référence active (`active`), les autres archives disponibles (`available`) et les archives illisibles ou mal formées (`invalid`). Les archives invalides apparaissent par identifiant dans chaque périmètre sélectionné, car leur contenu ne permet pas de les filtrer de manière fiable.
- **Compatibilité**. L’archive peut couvrir toutes les combinaisons de pilote, moteur et version que Stele simulerait (`compatible`), une partie (`partial`) ou aucune (`incompatible`). La valeur `unknown` indique que Stele n’a pas pu vérifier l’archive ou les migrations locales. Une restauration exige toujours une simulation réussie.
- **Détails**. Avec `--verbose`, consultez les cibles modifiées et conservées, les rapports d’origine, les références précédente et restaurée, les dérogations forcées, les motifs et les cibles manquantes. Évitez les données sensibles dans les motifs, également visibles en JSON et en HTML.

Utilisez `--json` pour obtenir un objet contenant `activeId`, `activeStatus`, `total`, `limit`, `offset` et `entries`. Ajoutez `--simulate --report` pour inclure la même page dans le rapport HTML et sous `baselines` dans `report.json`, même en cas d’échec de la simulation. La consultation est incompatible avec une approbation, une mise à jour ou une restauration.

#### Restaurer une référence de simulation

Utilisez `--restore-baseline` pour sélectionner une archive par numéro ou identifiant, puis confirmez les changements proposés. Stele présente les archives de la plus récente à la plus ancienne avec leurs pilotes, moteurs et versions. Pour automatiser la restauration, affectez à `BASELINE_ID` le nom de l’archive sans l’extension `.json`. L’identifiant est obligatoire avec `--yes`.

```sh
bun run stele migration:review --simulate --report --restore-baseline
bun run stele migration:review --simulate --report --restore-baseline "$BASELINE_ID" --dry-run
bun run stele migration:review --simulate --report --restore-baseline "$BASELINE_ID" --persistence orm --all-dialects --yes
```

Stele lit le dossier `history/` voisin du fichier actif, y compris si vous avez défini `simulation.comparison.baseline`. La simulation s’exécute sur des bases temporaires. Stele restaure les mesures, les paramètres d’échantillonnage et les identifiants des rapports d’origine pour les seules cibles simulées. Les autres entrées restent inchangées. Pour restaurer une migration plus ancienne, passez sa version à `migration:review`. Utilisez `--persistence`, `--all` et `--all-dialects` pour choisir les pilotes et les dialectes SQL.

- Les rapports HTML et JSON comparent la simulation à l’archive choisie (`comparison`) et, si elle existe, à la référence active (`baselineComparison`). Pour une restauration seule, la comparaison avec la référence active est informative. Les contrôles d’approbation restent en vigueur si vous validez des migrations. Un fichier explicite `--compare autre.json` ajoute un contrôle distinct.
- Un constat critique par rapport à l’archive bloque la restauration. Avec `--strict`, les avertissements sont aussi bloquants. Vous pouvez justifier une exception avec `--force --reason "Surcoût de l’index accepté"`. Un échec de simulation ou une cible absente de l’archive annule toute la restauration, même avec `--force`.
- Stele crée une nouvelle archive horodatée avec les identifiants des références restaurée et remplacée, les cibles, les comparaisons et le motif éventuel. Les archives antérieures restent intactes. Avec `--dry-run`, seuls les rapports de simulation sont écrits. Utilisez `--restore-baseline` et `--update-baseline` dans deux commandes distinctes.

#### Nettoyer les références de simulation

Prévisualisez la sélection avant de confirmer le nettoyage. Par défaut, Stele conserve les 10 archives les plus récentes **par pilote, moteur et version de migration**, ainsi que toutes celles de 90 jours ou moins. Stele déplace un fichier vers la corbeille uniquement si chacune de ses entrées dépasse les deux limites. L’âge est calculé à partir de la date de décision enregistrée.

```sh
bun run stele migration:review --prune-baselines --dry-run
bun run stele migration:review --prune-baselines --keep 10 --older-than 90d --persistence mongodb
bun run stele migration:review --simulate --report --prune-baselines --all --all-dialects --dry-run
```

Le pilote et le moteur actifs déterminent le périmètre par défaut. Précisez une version de migration ou utilisez `--persistence`, `--all` ou `--all-dialects`. Un nettoyage MongoDB conserve une archive entière si elle contient aussi des entrées SQL. Stele protège la référence active, ses sources, les restaurations et leurs archives d’origine, ainsi que les fichiers invalides. Les bases de l’application et les fichiers de migration restent intacts.

Configurez la conservation dans `stele.config.ts`. Les options de la commande ont priorité sur les réglages du moteur, puis sur ceux du projet. Les nombres et durées doivent être des entiers positifs. Ajoutez le suffixe `d` à la valeur de `--older-than`.

```ts
export default {
  drivers: ["orm", "mongodb"],
  simulation: {
    comparison: {
      retention: {
        keep: 10,
        olderThanDays: 90,
        trashRetentionDays: 30,
        engines: {
          postgres: { keep: 20, olderThanDays: 180 },
          mongodb: { keep: 15, olderThanDays: 120 },
        },
      },
    },
  },
} as const;
```

- Le nettoyage autonome fonctionne hors connexion par défaut. Avec `--simulate --report`, Stele exige au moins une simulation réussie, aucun échec et une comparaison réussie si elle est demandée. Consultez le rapport HTML ou le champ `pruning` du JSON pour connaître les décisions et les volumes en octets. Avec `--dry-run`, seuls les rapports explicitement demandés sont écrits.
- Stele demande confirmation avant tout déplacement ou suppression définitive. En mode automatisé, `--yes` confirme **les deux actions**. Chaque nettoyage effectué crée un journal horodaté dans `pruning/`, à côté de `history/`. La mise en corbeille dans `trash/` ne libère pas encore d’espace disque.
- Un nettoyage ultérieur confirmé supprime définitivement les fichiers éligibles après 30 jours en corbeille par défaut. Stele vérifie de nouveau le périmètre, les règles de conservation et l’empreinte du fichier. Avant cette suppression, utilisez `bun run stele migration:review --simulate --report --restore-baseline "$BASELINE_ID"` avec l’identifiant du journal pour récupérer l’archive et restaurer les cibles sélectionnées.

#### Consulter la corbeille des références

Utilisez `--list-baselines --trash` pour consulter le dossier `trash/` voisin de l’historique, y compris si `simulation.comparison.baseline` désigne un fichier personnalisé. La commande seule fonctionne hors connexion et ne modifie aucun fichier.

```sh
bun run stele migration:review --list-baselines --trash
bun run stele migration:review --list-baselines --trash --sort expires-at --verbose
bun run stele migration:review --list-baselines --trash --persistence mongodb --json --limit 5
bun run stele migration:review --list-baselines --trash --all --all-dialects --simulate --report
```

Stele affiche d’abord les archives mises en corbeille le plus récemment (`--sort trashed-at`). Utilisez `--sort expires-at` pour voir les échéances les plus proches en premier. Les filtres par pilote, dialecte et version sont les mêmes que pour l’historique. Stele filtre et trie les résultats avant d’appliquer `--offset` et `--limit`.

- Stele calcule la **date d’expiration** à partir de la date de mise en corbeille inscrite sur le reçu et du délai actuel défini par `simulation.comparison.retention.trashRetentionDays` (30 jours par défaut). À zéro jour restant, le délai de grâce est écoulé. Une archive vérifiée reste récupérable jusqu’à sa suppression lors d’un nettoyage confirmé.
- L’**éligibilité à la purge** dépend des règles de nettoyage en vigueur. Pour une archive mixte, seules les cibles sélectionnées sont affichées. La purge exige que toutes les cibles soient sélectionnées et éligibles. Ajoutez `--verbose` pour connaître le motif de protection et obtenir une commande de restauration si l’archive couvre les simulations sélectionnées. La restauration exige une simulation réussie et une confirmation.
- Stele contrôle l’**intégrité** de l’archive en vérifiant son reçu et son empreinte SHA-256. Les fichiers invalides ou modifiés, les reçus absents ou orphelins et les identifiants en double apparaissent en fin de liste, avec un diagnostic et sans commande de restauration. Leurs cibles étant incertaines, ces entrées apparaissent dans chaque périmètre sélectionné.

Avec `--json`, le résumé `summary` porte sur toute la sélection filtrée. Le total `recoverable` inclut les entrées `purgeEligible`. Le champ `invalid` compte les entrées non vérifiées et `bytes` inclut les archives et leurs reçus. Ajoutez `--simulate --report` pour inclure la même page dans le rapport HTML et sous `baselines` dans `report.json`. Cette consultation ne déclenche aucun nettoyage.

#### Restaurer la corbeille dans l’historique

Utilisez `--restore-trash` pour remettre des archives dans `history/` **sans modifier la référence active**. Stele préserve chaque fichier à l’octet près, avec son identifiant, ses mesures et sa date de décision d’origine. Une fois la restauration réussie, Stele retire de `trash/` l’archive et son reçu. Utilisez séparément `--restore-baseline` pour activer des mesures archivées.

```sh
bun run stele migration:review --restore-trash
bun run stele migration:review --restore-trash "$BASELINE_ID" --persistence mongodb
bun run stele migration:review --restore-trash --all-matching --all --all-dialects --dry-run --json
bun run stele migration:review --restore-trash --all-matching --older-than 7d --simulate --report
```

- **En mode interactif**, Stele affiche les archives éligibles par date de mise en corbeille, de la plus récente à la plus ancienne. Saisissez des numéros ou des identifiants séparés par des virgules, puis confirmez. Appuyez sur Entrée pour annuler.
- **Pour une seule archive**, utilisez un identifiant obtenu avec `--list-baselines --trash`, sans chemin ni extension. Si la restauration est impossible, la commande renvoie une erreur.
- **Pour une restauration en lot**, utilisez `--all-matching` pour sélectionner toutes les archives éligibles du périmètre. Ajoutez `--all` pour inclure tous les pilotes configurés et `--all-dialects` pour inclure tous les dialectes SQL. Pour automatiser la confirmation, `--yes` exige un identifiant ou `--all-matching`.

Par défaut, Stele utilise le pilote et le moteur actifs. Toutes les cibles d’une archive doivent correspondre aux pilotes, aux moteurs et à la version de migration éventuellement sélectionnés. `--older-than 7d` sélectionne les fichiers mis en corbeille depuis plus de sept jours. Les archives expirées restent récupérables jusqu’à leur purge.

Stele vérifie chaque reçu et chaque empreinte SHA-256. Les fichiers invalides, les doublons identiques et les fichiers en conflit restent en place, sans écrasement. Si une archive sélectionnée, son reçu ou sa destination change pendant la confirmation, Stele interrompt tout le lot. Chaque restauration effectuée crée un journal horodaté dans `restorations/`, à côté de `history/`.

La commande seule fonctionne hors connexion par défaut. Prévisualisez la sélection avec `--dry-run` et utilisez `--json` pour obtenir le détail. Le champ `summary.bytes` indique le volume des archives sélectionnées en octets et `summary.restored` le nombre d’archives effectivement restaurées. Ajoutez `--simulate --report` pour générer les rapports HTML et JSON. Le résultat figure sous `trashRestore` dans `report.json`. L’absence de simulation, un échec ou une comparaison bloquante empêche la restauration.

#### Consulter l’historique des restaurations

Utilisez `--list-restorations` pour consulter les opérations `--restore-trash` terminées, consignées dans le dossier `restorations/` voisin de l’historique du projet. La commande seule fonctionne hors connexion et ne modifie aucun fichier. Chaque ligne représente une opération, de la plus récente à la plus ancienne. Ajoutez `--verbose` pour afficher les identifiants des archives, les résultats et les cibles correspondantes.

```sh
bun run stele migration:review --list-restorations
bun run stele migration:review --list-restorations --persistence mongodb --since 30d --verbose
bun run stele migration:review --list-restorations --all --all-dialects --verify --json --limit 10 --offset 10
bun run stele migration:review --list-restorations --archive-id "$BASELINE_ID" --include-baseline-restores
bun run stele migration:review --simulate --report --list-restorations --verify
```

- Pour élargir les **sources**, ajoutez `--include-baseline-restores`. Stele inclut les décisions archivées de `--restore-baseline` portant la mention `recoveredFromTrash`. Seules les cibles activées par la décision sont affichées. Les activations ordinaires depuis l’historique sont exclues.
- Le **périmètre** par défaut correspond au pilote et au moteur actifs. Choisissez une version de migration ou utilisez `--persistence`, `--all` ou `--all-dialects`. Utilisez `--since 30d` pour les opérations des 30 derniers jours et `--archive-id` pour rechercher l’identifiant de l’archive d’origine. Un fichier restauré compte une seule fois par opération, même si plusieurs cibles correspondent.
- La **vérification** avec `--verify` indique l’état actuel de chaque archive restaurée (`available`, `active`, `trashed`, `missing` ou `invalid`) tout en préservant le résultat historique. Les nouvelles restaurations enregistrent une empreinte SHA-256. Pour les anciennes entrées sans empreinte, Stele contrôle la structure, les cibles et la taille si elle est connue, puis indique `structural`.

Le résumé porte sur toute la sélection avant pagination (limite de 10 et décalage de 0 par défaut). Il indique le nombre d’opérations, de fichiers restaurés, de conflits, de doublons et d’anomalies ainsi que le volume connu en octets. Le champ `unknownBytes` compte les archives dont la taille d’origine est inconnue. Les journaux illisibles sont comptés séparément dans `invalidJournals`, car leur périmètre est incertain. Utilisez `--json` pour obtenir une page ou ajoutez `--simulate --report` pour inclure cette page dans le rapport HTML et sous `restorations` dans `report.json`, même en cas d’échec de la simulation.

#### Nettoyer les journaux de restauration

Utilisez `--prune-restorations` pour nettoyer les journaux des opérations `--restore-trash` terminées dans `restorations/`. La commande seule fonctionne hors connexion par défaut. Elle préserve la référence active, les décisions archivées (y compris celles de `--restore-baseline`) et la corbeille des références.

```sh
bun run stele migration:review --prune-restorations --dry-run
bun run stele migration:review --prune-restorations --persistence mongodb --keep 20 --older-than 180d --dry-run
bun run stele migration:review --prune-restorations --all --all-dialects --dry-run --json
bun run stele migration:review --simulate --report --prune-restorations --dry-run
```

Par défaut, Stele conserve les **10 dernières opérations par pilote, moteur et version de migration** ainsi que tous les journaux confirmés au cours des **90 derniers jours**. Un lot compte une seule fois par cible restaurée. Le périmètre par défaut correspond au pilote et au moteur actifs. Choisissez une version de migration ou utilisez `--persistence`, `--all` ou `--all-dialects` pour le modifier. Chaque cible du journal doit appartenir au périmètre et dépasser les deux seuils de conservation.

Dans `stele.config.ts`, configurez `simulation.comparison.restorationRetention` indépendamment de la conservation des références. Les options `--keep 20` et `--older-than 180d` priment sur les réglages du moteur, puis sur ceux du projet. Elles conservent les 20 dernières opérations par cible et tous les journaux confirmés au cours des 180 derniers jours. Utilisez des entiers positifs et ajoutez `d` au nombre de jours.

```ts
export default {
  drivers: ["orm", "mongodb"],
  simulation: {
    comparison: {
      restorationRetention: {
        keep: 10,
        olderThanDays: 90,
        trashRetentionDays: 30,
        engines: {
          postgres: { keep: 20 },
          mongodb: { olderThanDays: 180 },
        },
      },
    },
  },
} as const;
```

- Commencez par `--dry-run` pour voir les déplacements prévus, les suppressions définitives et les fichiers protégés. Ajoutez `--json` pour obtenir les décisions et les volumes en octets. Avec `--simulate --report`, le plan figure dans le rapport HTML et sous `pruning` dans le rapport JSON. L’absence de simulation, un échec ou une comparaison bloquante empêche le nettoyage. La prévisualisation écrit uniquement les rapports demandés.
- Après confirmation, Stele déplace chaque journal éligible sans le modifier dans `restoration-trash/` avec un reçu SHA-256. Un **nettoyage ultérieur confirmé** peut le supprimer définitivement après 30 jours en corbeille par défaut. Stele revérifie le périmètre, la conservation et le reçu, puis préserve les fichiers invalides ou en conflit. **`--yes` confirme à la fois les déplacements et les suppressions définitives.**
- Si une restauration a ignoré une archive illisible, Stele conserve le journal et indique `unknown-target` quand il ne peut pas vérifier toutes les cibles.
- Chaque nettoyage effectué crée une trace dans `restoration-pruning/` à côté de `history/`. Les dossiers suivent le chemin configuré pour la référence. Utilisez `--list-restorations` pour consulter les journaux restants ou `--empty-restorations-trash` pour purger la corbeille sans y déplacer de nouveaux journaux.

#### Consulter les journaux de restauration en corbeille

Utilisez `--list-restorations --trash` pour lire `restoration-trash/` à côté du dossier d’historique configuré. La commande seule fonctionne hors connexion et laisse tous les fichiers intacts, même les journaux expirés. Pour consulter les archives de référence, utilisez `--list-baselines --trash`.

```sh
bun run stele migration:review --list-restorations --trash
bun run stele migration:review --list-restorations --trash --sort expires-at --verbose
bun run stele migration:review --list-restorations --trash --persistence mongodb --trashed-since 7d
bun run stele migration:review --list-restorations --trash --since 180d --archive-id "$BASELINE_ID" --verify
bun run stele migration:review --list-restorations --trash --all --all-dialects --json --limit 5 --offset 5
bun run stele migration:review --list-restorations --trash --simulate --report
```

- **Périmètre.** Le pilote et le moteur actifs s’appliquent par défaut. Choisissez une version de migration ou utilisez `--persistence`, `--all` ou `--all-dialects`. Seules les cibles correspondantes d’un journal mixte apparaissent. Comme pour `--prune-restorations`, Stele vérifie l’éligibilité du journal entier à la purge. Par exemple, une sélection MongoDB protège un journal qui contient aussi des cibles SQL. Quand `database` et `orm` coexistent, `--persistence database` inclut les migrations ORM partagées uniquement pour les dialectes sans catalogue SQL direct.
- **Dates.** Combinez `--since 180d` pour la date de restauration et `--trashed-since 7d` pour la date de mise en corbeille. Les mises en corbeille les plus récentes apparaissent en premier par défaut (`--sort trashed-at`). Utilisez `--sort expires-at` pour afficher les échéances les plus proches. Zéro jour restant indique la fin du délai de grâce défini par `simulation.comparison.restorationRetention.trashRetentionDays`. Les règles de conservation en vigueur peuvent encore protéger le journal.
- **Intégrité.** Stele vérifie systématiquement chaque journal et son reçu SHA-256. Les entrées invalides, dont les reçus orphelins et les identifiants en double, figurent en fin de liste avec un diagnostic pour chaque périmètre sélectionné, car leurs dates et leurs cibles sont incertaines. Ajoutez `--verify` pour contrôler l’état actuel des archives restaurées et `--verbose` pour obtenir le détail. `--archive-id` cible l’archive d’origine. L’option `--include-baseline-restores` est réservée à l’historique hors corbeille.

Le bilan couvre toute la sélection avant pagination. Avec `--json`, `summary.bytes` mesure la taille des journaux et de leurs reçus, tandis que `summary.archiveBytes` mesure celle des archives restaurées correspondant à la sélection. Consultez `purgeReason` pour connaître le motif de protection. Ajoutez `--simulate --report` pour inclure la même page dans le rapport HTML et sous `restorations` dans `report.json` avec `trash` à `true`, même en cas d’échec de la simulation.

#### Récupérer les journaux de restauration

Utilisez `--restore-restorations` pour remettre un journal de `restoration-trash/` dans `restorations/` à côté du dossier d’historique configuré. Stele conserve son identifiant, ses dates et son contenu d’origine. Un journal expiré reste récupérable jusqu’à sa suppression par un nettoyage. La récupération préserve la référence active, les décisions archivées et la corbeille des références. Elle ne rejoue jamais l’opération d’origine.

```sh
bun run stele migration:review --list-restorations --trash --verbose
bun run stele migration:review --restore-restorations
bun run stele migration:review --restore-restorations "$JOURNAL_ID" --verify
bun run stele migration:review --restore-restorations --all-matching --persistence mongodb --trashed-since 7d --dry-run
bun run stele migration:review --restore-restorations --all-matching --since 180d --archive-id "$BASELINE_ID" --all --all-dialects --dry-run --json
bun run stele migration:review --restore-restorations "$JOURNAL_ID" --simulate --report --dry-run
```

- **Sélection.** Relevez l’identifiant du journal avec `--list-restorations --trash`. Sans identifiant, saisissez un ou plusieurs numéros ou identifiants de journaux séparés par des virgules. Appuyez sur Entrée pour annuler. Utilisez `--all-matching` pour traiter un lot. L’option `--yes` exige un identifiant de journal ou `--all-matching`.
- **Filtres.** Utilisez `--since` pour la date de restauration d’origine, `--trashed-since` pour la mise en corbeille du journal et `--archive-id` pour une archive consignée dans l’opération. Stele sélectionne des journaux entiers. Toutes les cibles enregistrées doivent correspondre aux pilotes, aux moteurs et à la version de migration éventuellement sélectionnée. Par défaut, Stele utilise le pilote et le moteur actifs. Ajustez le périmètre avec `--persistence`, `--all` ou `--all-dialects`.
- **Contrôles.** Stele vérifie systématiquement le journal et son reçu SHA-256. Dans un lot, il ignore les fichiers invalides, les copies identiques et les destinations en conflit. Un identifiant explicite inéligible provoque un échec. Avec `--verify`, l’état actuel de chaque archive restaurée est informatif. Une archive absente ou altérée reste en l’état et ne bloque pas la récupération du journal.
- **Confirmation.** Prévisualisez le résultat avec `--dry-run` et ajoutez `--json` pour obtenir le détail des décisions. Après confirmation, Stele revérifie la configuration et tous les fichiers sélectionnés. Une modification ou l’apparition d’une destination bloque le lot entier. Stele enregistre ensemble les journaux récupérés, la suppression des reçus et la trace d’audit dans `restoration-recoveries/`. La date de restauration d’origine reste celle utilisée lors des prochains nettoyages.

La commande seule fonctionne hors connexion par défaut. Avec `--simulate --report`, l’absence de simulation, un échec ou une comparaison bloquante empêche la récupération. Le résultat figure dans le rapport HTML et sous `restorationRecovery` dans `report.json`. La prévisualisation écrit uniquement les rapports demandés.

#### Vider la corbeille des journaux de restauration

Utilisez `--empty-restorations-trash` pour **supprimer définitivement** les journaux éligibles et leurs reçus dans `restoration-trash/`. Stele préserve les journaux dans `restorations/`, les références, les archives restaurées et les traces d’audit existantes. La commande seule fonctionne hors connexion par défaut.

```sh
bun run stele migration:review --empty-restorations-trash --dry-run
bun run stele migration:review --empty-restorations-trash --persistence mongodb --older-than 60d --dry-run
bun run stele migration:review --empty-restorations-trash --all --all-dialects --dry-run --json
bun run stele migration:review --empty-restorations-trash --simulate --report --dry-run
```

Commencez par `--dry-run` pour consulter les suppressions prévues et les motifs de protection. Par défaut, Stele sélectionne le pilote et le moteur actifs. Choisissez une version de migration ou utilisez `--persistence`, `--all` ou `--all-dialects` pour ajuster le périmètre. Chaque cible du journal doit appartenir au périmètre et satisfaire les règles de conservation en vigueur dans `simulation.comparison.restorationRetention`.

- `--older-than 60d` exige **plus de 60 jours en corbeille** à compter de la date `movedAt` du reçu. Avec `--prune-restorations`, la même option mesure le temps écoulé depuis la restauration d’origine. Pour la purge, Stele applique le minimum `keep` configuré. L’option `--keep` est réservée au nettoyage de l’historique.
- `--force --reason "Nettoyage du stockage validé"` lève uniquement le délai de grâce (`trashRetentionDays`, 30 jours par défaut). Le filtre d’ancienneté, les règles de conservation et la confirmation restent en vigueur. Indiquez un motif sans données sensibles. Stele l’inscrit dans la trace d’audit et les rapports.
- Stele vérifie chaque reçu SHA-256 et conserve les fichiers invalides, les journaux ou reçus orphelins et les journaux dont l’identifiant existe déjà dans l’historique. Retirez `--dry-run` et confirmez pour lancer la purge. Utilisez `--yes` pour automatiser la confirmation. Si la sélection, les fichiers à supprimer ou la configuration changent pendant la confirmation, Stele bloque la purge.

Avec `--json`, `summary.purge` indique le nombre de journaux sélectionnés et `summary.purgeBytes` le volume en octets, reçus compris. Seul l’état `completed` indique une suppression effective. Chaque purge effectuée ajoute une trace d’audit dans `restoration-pruning/`.

Ajoutez `--simulate --report` pour générer les rapports HTML et JSON. Dans `report.json`, `pruning.operation` vaut `empty-restorations-trash`. L’absence de simulation, un échec ou une comparaison bloquante empêche la suppression, même avec `--force`. La prévisualisation écrit uniquement les rapports demandés.

#### Vider la corbeille des références

Utilisez `--empty-trash` pour **supprimer définitivement** les archives éligibles et leurs reçus dans `trash/`. Stele préserve la référence active et le contenu de `history/`. Commencez par `--dry-run` pour vérifier les identifiants sélectionnés, les entrées protégées, les contrôles d’intégrité et le nombre d’octets récupérables.

```sh
bun run stele migration:review --empty-trash --dry-run
bun run stele migration:review --empty-trash --persistence mongodb --older-than 60d --dry-run
bun run stele migration:review --empty-trash --all --all-dialects --dry-run --json
bun run stele migration:review --empty-trash --simulate --report --dry-run
```

Stele sélectionne le pilote et le moteur actifs par défaut. Comme pour le nettoyage de l’historique, vous pouvez indiquer une version de migration ou utiliser `--persistence`, `--all` et `--all-dialects`. Toutes les cibles d’une archive mixte doivent être sélectionnées et éligibles. La commande seule fonctionne hors connexion par défaut. Stele demande confirmation avant la suppression. Utilisez `--yes` pour automatiser la confirmation.

- Le délai de grâce dépend de `simulation.comparison.retention.trashRetentionDays` (30 jours par défaut). Ici, `--older-than 60d` sélectionne les archives **en corbeille depuis plus de 60 jours** d’après la date du reçu. Les règles d’âge et le nombre minimal de références à conserver par moteur restent inchangés.
- Pour une suppression anticipée, ajoutez `--force --reason "Nettoyage du stockage validé"`. Seul le délai de grâce est levé. Le filtre d’ancienneté, les règles de rétention, la confirmation et les protections des références actives, comparées ou restaurées restent en vigueur. Indiquez un motif sans données sensibles. Stele l’inscrit dans le journal d’audit et les rapports.
- Stele vérifie l’archive et l’empreinte SHA-256 inscrite sur le reçu, conserve les entrées invalides et signale les anomalies. Si des fichiers changent pendant la confirmation, Stele bloque l’opération. Chaque purge effectuée crée un journal horodaté dans `pruning/`, à côté de `trash/`.

Avec `--json`, Stele renvoie un objet dont le champ `operation` vaut `empty-trash`. Consultez `status` avant d’interpréter `summary.purge` et `summary.purgeBytes`. Seul l’état `completed` indique une suppression effective. Ajoutez `--simulate --report` pour générer les rapports HTML et JSON. Le même objet figure sous `pruning` dans `report.json`. L’absence de simulation, un échec ou une comparaison bloquante empêche la purge, même avec `--force`. Avec `--dry-run`, seuls les rapports demandés sont écrits.

#### Gérer les traces d’audit

Utilisez `--list-audits` pour consulter les opérations de maintenance passées. Les commandes d’audit fonctionnent hors connexion par défaut et préservent les références, les archives et les journaux de restauration. Chaque commande accepte `--audit-operation` avec un nom d’opération du tableau.

| Dossier d’origine | Valeurs de `--audit-operation` |
| --- | --- |
| `pruning/` | `prune-baselines` (y compris les traces sans champ d’opération), `empty-trash` |
| `restoration-pruning/` | `prune-restorations`, `empty-restorations-trash` |
| `restoration-recoveries/` | `restore-restorations` |
| `audit-maintenance/` | `prune-audits`, `restore-audits`, `empty-audits-trash` |

```sh
bun run stele migration:review --list-audits --audit-operation prune-restorations --since 30d --verbose
bun run stele migration:review --list-audits --all --all-dialects --limit 10 --offset 0 --json
bun run stele migration:review --prune-audits --persistence mongodb --keep 20 --older-than 180d --dry-run
bun run stele migration:review --list-audits --trash --sort expires-at --trashed-since 7d
bun run stele migration:review --restore-audits "$AUDIT_ID" --dry-run
bun run stele migration:review --restore-audits --all-matching --trashed-since 7d --dry-run
bun run stele migration:review --empty-audits-trash --older-than 60d --simulate --report --dry-run
```

Toutes ces commandes utilisent le pilote et le moteur actifs par défaut. Choisissez une version de migration ou utilisez `--persistence`, `--all` ou `--all-dialects` pour ajuster le périmètre. La liste affiche uniquement les cibles correspondantes et applique les filtres avant la pagination. Elle masque les motifs saisis librement et place les entrées invalides en fin de liste sans en exposer le contenu. Avant toute modification, Stele vérifie l’intégrité de la trace et exige que **toutes ses cibles** appartiennent au périmètre.

- **Consulter ou récupérer.** Pour consulter ou récupérer des traces, filtrez par date d’opération avec `--since`. Dans la corbeille, `--trashed-since` filtre par date de mise en corbeille. Triez la corbeille par `trashed-at` ou `expires-at`. Pour `--restore-audits`, renseignez `AUDIT_ID` avec un identifiant de `--list-audits --trash`, choisissez les traces dans le menu ou ajoutez `--all-matching`. La récupération remet chaque trace dans son dossier d’origine sans rejouer l’opération.
- **Nettoyer.** Configurez `simulation.comparison.auditRetention` séparément dans `stele.config.ts`, avec les mêmes options que `restorationRetention`. Par défaut, Stele conserve les 10 dernières traces par opération, pilote, moteur et version, ainsi que toutes les traces de 90 jours ou moins. Seules les traces d’une modification effective comptent dans le minimum de la cible. Une cible ignorée lors de l’opération reste prise en compte pour protéger le fichier. Stele déplace les traces éligibles dans `audit-trash/` avec leurs reçus SHA-256. Un nettoyage ultérieur confirmé peut les supprimer définitivement après 30 jours en corbeille.
- **Purger.** `--empty-audits-trash` supprime définitivement les traces éligibles et leurs reçus en corbeille. Ici, `--older-than` mesure la durée en corbeille. Avec `--prune-audits`, cette option mesure l’âge de la trace. `--force --reason "Nettoyage du stockage validé"` lève uniquement le délai de grâce. Indiquez un motif sans données sensibles.

Prévisualisez les changements avec `--dry-run`, puis retirez cette option et confirmez. Utilisez `--yes` pour automatiser la confirmation, y compris les suppressions définitives. Pour une récupération, associez `--yes` à un identifiant ou à `--all-matching`. Chaque modification effectuée crée une trace compacte dans `audit-maintenance/`, soumise aux mêmes règles de conservation.

Utilisez `--json` pour le résultat ou `--simulate --report` pour le rapport HTML et le champ `audits` de `report.json`. L’absence de simulation, un échec ou une comparaison bloquante empêche les modifications. La prévisualisation écrit uniquement les rapports demandés.

#### Automatiser le nettoyage des migrations

Utilisez `migration:review --cleanup` ou son raccourci `migration:cleanup` pour nettoyer en une fois les archives de référence, les journaux de restauration et les traces d’audit. Chaque catégorie conserve ses règles dans `simulation.comparison` de `stele.config.ts` (respectivement `retention`, `restorationRetention` et `auditRetention`). Le nettoyage groupé refuse `--keep`, `--older-than` et `--force`.

```sh
bun run stele migration:review --cleanup --dry-run
bun run stele migration:cleanup --persistence mongodb --dry-run --json
bun run stele migration:cleanup --all --all-dialects --purge-expired --dry-run
bun run stele migration:review --cleanup --simulate --report --compare --dry-run
```

Par défaut, Stele utilise le pilote et le moteur actifs. Choisissez une version de migration ou utilisez `--persistence`, `--all` ou `--all-dialects` pour ajuster le périmètre. Le nettoyage seul fonctionne hors connexion par défaut. Avec un [verrou distribué](#coordonner-le-nettoyage-entre-serveurs), l’aperçu manuel et le nettoyage utilisent tous deux l’heure de la base de coordination. L’aperçu consulte cette base en lecture seule. Si le projet utilise uniquement la mémoire, Stele refuse le nettoyage explicite faute de cible et ignore le nettoyage automatique.

Avec `--simulate --report`, seuls les couples pilote et moteur effectivement simulés sont éligibles. Si un fichier contient aussi une cible non simulée, Stele conserve le fichier entier. Pour couvrir les fichiers mixtes d’un projet configuré avec les trois pilotes, utilisez `--all --all-dialects`.

**Exécution manuelle ou avec cron.** Prévisualisez le plan avec `--dry-run`. Retirez cette option pour confirmer en une fois le nettoyage des trois historiques, ou utilisez `--yes` en CI ou avec cron. Par défaut, Stele déplace les fichiers éligibles dans leurs corbeilles respectives. **La suppression définitive exige `--purge-expired`** et concerne uniquement les fichiers expirés en corbeille qui satisfont toujours les contrôles de conservation et d’intégrité.

Planifiez une seule exécution à la fois dans le même répertoire de projet persistant. Gardez les secrets hors de la commande. Cet exemple cron pour Linux utilise `flock` pour éviter le chevauchement des exécutions quotidiennes à 3 h 15. Adaptez les chemins à votre installation.

```text
PATH=/usr/local/bin:/usr/bin:/bin
15 3 * * * cd /srv/api && /usr/bin/flock -n . /usr/local/bin/bun run stele migration:cleanup --yes --json
```

**Après un rapport réussi.** Pour activer le nettoyage automatique, ajoutez `autoCleanup` aux réglages de comparaison existants.

```ts
export default {
  drivers: ["orm", "mongodb"],
  simulation: {
    comparison: {
      autoCleanup: { afterReport: true, purgeExpired: false },
    },
  },
} as const;
```

Avec `afterReport: true`, un appel réussi à `migration:review --simulate --report` déclenche le nettoyage sans demander confirmation. Activez `purgeExpired: true` pour inclure la suppression définitive des fichiers expirés éligibles en corbeille. Ces réglages concernent uniquement le nettoyage après un rapport. Ajoutez `--no-cleanup` pour le suspendre une fois ou `--dry-run` pour le prévisualiser. Une consultation, une maintenance explicite, une approbation, une mise à jour ou une restauration de référence ne déclenchent aucun nettoyage supplémentaire.

**Résultats.** Pour le nettoyage explicite, `--json` renvoie le bilan groupé. Avec `--simulate --report`, consultez le rapport HTML ou le champ `cleanup` de `report.json`. Vérifiez `status`, `trigger` (`command` ou `report`), `summary` et les détails sous `baselines`, `restorations` et `audits`. Le total `summary.purgeBytes` inclut les reçus. Seul l’état `completed` indique que les changements ont été appliqués. Un échec de simulation ou une comparaison bloquante empêche le nettoyage. La prévisualisation écrit uniquement les rapports demandés.

#### Reprendre un nettoyage interrompu

Pour les nettoyages manuels, automatiques après rapport ou planifiés, Stele enregistre un plan en attente avant de modifier les historiques. Il contrôle l’intégrité des fichiers et les règles de conservation avant de terminer le plan. Après une interruption, relancez la même commande avec **le même périmètre et les mêmes options**, y compris la clé initiale si vous en aviez fourni une. Stele reprend le plan enregistré. En cas de conflit, la reprise s’arrête pour vous permettre de vérifier les fichiers d’origine et la configuration.

**Retrouver un résultat après une perte de réponse.** Ajoutez l’option facultative `--idempotency-key <clé>` dès la première tentative. Prévisualisez les changements, puis lancez la deuxième commande et confirmez. Si vous perdez la réponse, répétez uniquement la deuxième commande.

```sh
bun run stele migration:cleanup --dry-run --json
bun run stele migration:cleanup --idempotency-key api-4821 --json
```

- Utilisez une nouvelle clé pour chaque nettoyage distinct, y compris chaque nouvelle tâche en CI. Elle doit respecter `^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$` (1 à 128 caractères). N’y placez aucun secret.
- `migration:cleanup` et `migration:review --cleanup` acceptent une clé. Avec `autoCleanup.afterReport: true`, vous pouvez aussi utiliser `migration:review --simulate --report --idempotency-key api-report-4821`. Après un succès, réutiliser la clé renvoie le résultat enregistré sans recalculer le nettoyage, relancer la simulation ni publier un autre rapport. Sans clé, une commande après un succès démarre un nouveau nettoyage.
- Le planificateur attribue automatiquement une clé par échéance avec SQLite, PostgreSQL, MySQL ou MongoDB. Le nettoyage manuel ne modifie pas les échéances.

**Vérifiez la reprise.** Utilisez `--dry-run` ou, pour un nettoyage planifié, `migration:schedule --status`. Ces deux options préservent l’état de reprise. Une prévisualisation avec simulation peut toujours écrire les rapports explicitement demandés.

| État de reprise | Signification |
| --- | --- |
| `pending` | Un plan enregistré attend la prochaine exécution correspondante. |
| `resumed` | Stele a repris le plan interrompu. |
| `replayed` | Stele a renvoyé le résultat enregistré pour la clé. |

**Après un arrêt brutal**, vérifiez la reprise avant de vous fier à un rapport déjà présent. Stele écrit les rapports et les reçus avant de supprimer les originaux. Tant que la commande indique `pending`, le bilan décrit le lot confirmé et certaines suppressions peuvent rester à effectuer.

**Protégez les fichiers de reprise.** Conservez le dossier privé `.cleanup/` à côté de `history/` sur un stockage persistant. Son chemin par défaut est `.stele/baselines/migrations/.cleanup/`. Excluez-le de Git, y compris si vous personnalisez `simulation.comparison.baseline`. Le supprimer prive Stele des informations nécessaires pour reprendre un nettoyage ou reconnaître une exécution terminée. Les résultats associés à une clé explicite sont conservés sans expiration automatique.

#### Planifier le nettoyage avec Stele

Le planificateur intégré est **désactivé par défaut**. Lancez-le à la racine du projet pour qu’il trouve `stele.config.ts`. Ajoutez `cleanupSchedule` aux réglages de comparaison existants. Le nettoyage planifié applique les trois règles de conservation de `migration:cleanup` sans exiger de simulation. Le verrou local par défaut fonctionne sans serveur de base de données.

```ts
export default {
  drivers: ["orm", "mongodb"],
  simulation: {
    comparison: {
      cleanupSchedule: {
        dailyAtUtc: "03:15",
        persistence: "all",
        allDialects: true,
        purgeExpired: false,
      },
    },
  },
} as const;
```

- **Fréquence.** Choisissez un seul réglage. Avec `dailyAtUtc: "03:15"`, Stele lance un nettoyage quotidien à 3 h 15 UTC. Au premier démarrage, le nettoyage du jour est dû si cette heure est passée. Avec `everyMinutes: 60`, le premier nettoyage est dû immédiatement, puis le suivant 60 minutes après la fin du précédent. Indiquez un entier de 1 à 525600. Après une interruption, Stele effectue un seul rattrapage.
- **Périmètre.** Par défaut, Stele sélectionne le même pilote que `migration:cleanup`. Définissez `persistence` sur `"database"`, `"orm"`, `"mongodb"` ou `"all"`. Si le périmètre comprend un pilote SQL, utilisez `allDialects: true` pour inclure tous les dialectes SQL. Le planificateur reste inactif si le projet utilise uniquement la mémoire.
- **Suppression.** Les exécutions planifiées déplacent par défaut les fichiers éligibles dans la corbeille. Pour autoriser la suppression définitive des seuls fichiers expirés et éligibles en corbeille, définissez `purgeExpired: true` dans `cleanupSchedule`. Ce choix est indépendant de `autoCleanup` et de la commande manuelle.

```sh
bun run stele migration:schedule --status --json
bun run stele migration:schedule --dry-run --json
```

Consultez `due`, `lastRun`, `nextRunAt` et `scope` avec `--status`. Utilisez `--dry-run` pour prévisualiser le nettoyage sans écrire de fichiers, même avant la prochaine échéance. Dans les résultats d’un nettoyage planifié, `cleanup.trigger` vaut `"schedule"`.

**Depuis le CLI.** `bun run stele migration:schedule --once --json` effectue le nettoyage uniquement s’il est dû, puis quitte. Pour exécuter le planificateur au premier plan, lancez `bun run stele migration:schedule`. Ajoutez `--json` pour obtenir un objet JSON par ligne. Après un échec, le processus réessaie au bout d’une minute. À la réception de `SIGINT` ou `SIGTERM`, il attend la fin du nettoyage en cours avant de quitter.

**Dans l’application.** Enregistrez explicitement `CleanupScheduler` aux côtés de vos services existants. `start()` ou `listen()` démarre le service et `stop()` l’arrête.

```typescript
import { Application } from "stele-core";
import { CleanupScheduler } from "stele-core/scheduler";

export class Api extends Application {
  override readonly services = [CleanupScheduler];
}
```

**Verrouillage local.** Sans `distributedLock`, conservez `.stele/scheduler/` sur un disque local persistant et excluez-le de Git. Stele stocke l’état de la planification et son verrou dans `.stele/scheduler/cleanup.sqlite`, à part des données métier. Les instances qui partagent le même projet et le même disque local se coordonnent grâce à ce fichier. Les hôtes indépendants ont besoin d’un [verrou distribué](#coordonner-le-nettoyage-entre-serveurs) pour se coordonner. Aucun nettoyage planifié ne s’exécute lorsque toutes les instances sont arrêtées. Les commandes de nettoyage manuel ne modifient pas les échéances.

Le planificateur relit la configuration au moins une fois par minute entre deux traitements. Si un autre processus détient le verrou, `--once` renvoie `busy`. Après une interruption du nettoyage planifié, la prochaine tentative [reprend le plan enregistré](#reprendre-un-nettoyage-interrompu) pour cette échéance.

#### Coordonner le nettoyage entre serveurs

Pour lancer le planificateur sur plusieurs hôtes, ajoutez `distributedLock` à `simulation.comparison.cleanupSchedule` dans `stele.config.ts`. Choisissez un espace de noms propre au projet et à son environnement. Utilisez la même base de coordination, le même espace de noms, les mêmes horaires, cibles et chemins d’historique sur toutes les instances. Le moteur de verrouillage est indépendant des pilotes sélectionnés pour le nettoyage.

```ts
export default {
  drivers: ["orm", "mongodb"],
  simulation: {
    comparison: {
      cleanupSchedule: {
        dailyAtUtc: "03:15",
        persistence: "all",
        distributedLock: {
          namespace: "api-prod",
          backend: "postgres",
          scope: "shared",
        },
      },
    },
  },
} as const;
```

**Choisissez le mode adapté à vos fichiers.** Dans les deux modes, un verrou unique par espace de noms permet un seul traitement à la fois. Le serveur de base de données fournit l’heure et enregistre la dernière exécution terminée. Un changement de mode crée un nouvel enregistrement.

| `scope` | Fichiers d’historique | Suivi des exécutions |
| --- | --- | --- |
| `"shared"` (par défaut) | Toutes les instances partagent les mêmes historiques, rapports et dossier `.cleanup/` sur un stockage persistant | Un seul suivi commun. Une exécution sur un hôte compte pour tous. |
| `"per-server"` | Chaque serveur conserve ses propres historiques, rapports et dossier `.cleanup/` sur un stockage persistant | Un suivi par `STELE_SCHEDULER_SERVER_ID`. Définissez un identifiant distinct par jeu de fichiers et conservez-le après redémarrage. |

Utilisez de 1 à 63 caractères pour `namespace` et pour l’identifiant du serveur, obligatoire en mode `"per-server"`. Les deux doivent respecter `^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$`.

**Configurez la connexion.** Pour utiliser une base dédiée, définissez `STELE_SCHEDULER_URL` dans l’environnement. Cette variable a priorité sur `DATABASE_URL` pour `database` ou `orm` et sur `MONGODB_URL` pour MongoDB. Conservez les identifiants de connexion hors du dépôt.

Incluez le nom de la base dans l’URL. Stele déduit le réglage facultatif `backend` du protocole de l’URL. Sans URL dédiée, un projet qui combine SQL et MongoDB doit préciser `backend` pour choisir la connexion. Avec SQLite, le verrouillage distribué exige une URL distante dédiée.

- `"postgres"` utilise un verrou limité à la transaction.
- `"mysql"` utilise `GET_LOCK`. Dirigez toutes les instances vers un seul serveur primaire.
- `"mongodb"` exige `stele-mongodb` dans le projet. Il utilise un bail renouvelable de 30 secondes avec le niveau de confirmation d’écriture `majority`.

**Vérifiez avant de démarrer.** Exécutez `bun run stele migration:schedule --status --json` sur chaque hôte. Vérifiez `coordination.backend`, `coordination.scope` et `coordination.namespace`. Les options `--status` et `--dry-run` fonctionnent en lecture seule même si la table ou collection `stele_cleanup_schedule` est absente. Autorisez le planificateur à la créer et à la mettre à jour. Les migrations métier restent intactes.

**Passage au mode distribué.** Arrêtez les planificateurs locaux et terminez les nettoyages et opérations de maintenance en attente avant de changer de mode. Déployez la même configuration sur tous les hôtes avant de redémarrer. Stele ne copie pas les échéances SQLite dans la base distante. Prévisualisez le premier nettoyage avec `migration:schedule --dry-run` et vérifiez les fichiers éligibles avant d’activer la purge.

**Concurrence et pannes.** Si le verrou est pris, `--once` renvoie `busy`. En continu, Stele attend entre une et cinq secondes avant de réessayer pour éviter que les serveurs ne relancent tous la tâche au même instant. La maintenance manuelle utilise le même verrou sans modifier les échéances. Si la base de coordination est indisponible, Stele interrompt la tentative sans revenir à SQLite. Les modifications de fichiers restent en dehors de la transaction distante. La reprise dépend des fichiers persistants et du service de coordination. En cas de partition du réseau ou de perte du disque, Stele ne garantit pas une exécution unique.

#### Exécuter et vérifier les migrations

Lancez ces commandes à la racine du projet. Configurez `DATABASE_URL` pour SQL (par défaut `sqlite://./app.sqlite`) et `MONGODB_URL` avec le nom de la base pour MongoDB. Le pilote en mémoire ne nécessite aucune migration.

```sh
bun run stele migration:status
bun run stele migration:up --dry-run
bun run stele migration:up --steps 1
bun run stele migration:down --dry-run
```

Le CLI utilise en priorité `--persistence`, puis `PERSISTENCE_DRIVER`, puis `persistence` dans `stele.config.ts`. Pour cibler tous les pilotes configurés, lancez `migration:status --all` ou `migration:up --all`. Le schéma ORM partagé est traité une seule fois. Les ressources SQL autonomes ont leur propre historique. Stele vérifie les cibles puis applique les migrations successivement, sans transaction commune. En cas d’échec, contrôlez `migration:status --all` avant de réessayer.

- `status` et `--dry-run` consultent la base sans appliquer de changement. Par défaut, `up` applique toutes les versions en attente. `--steps N` limite le nombre de versions par historique.
- `bun run stele migration:down --yes` annule la dernière migration appliquée pour un seul pilote. Utilisez `--steps N` pour en annuler plusieurs. Suspendez les écritures concurrentes et sauvegardez les données avant l’annulation. La suppression d’une table ou collection non vide exige aussi `--allow-data-loss`. Cette option maintient les contrôles d’historique. Si Stele ne peut pas vérifier une opération inverse ORM personnalisée, examinez-la avec le CLI natif de l’ORM.
- L’ORM utilise le binaire `stele-orm` du projet et son historique `stele_migrations`. Le SQL direct utilise la table `stele_resource_migrations` et MongoDB la collection `stele_migrations`. Conservez les plans et les scripts ensemble. En cas de migration interrompue, de fichier appliqué modifié ou manquant, réconciliez l’historique avant de continuer.
- Stele reconnaît les anciens scripts de création générés. L’exécution directe des scripts autonomes SQL ou MongoDB ne renseigne pas l’historique. Une table ou collection préexistante est signalée par `external` et reste intacte. Vérifiez son schéma ou son validateur avant utilisation.

Par défaut, les tests générés utilisent la mémoire. Pour tester les adaptateurs persistants, définissez `STELE_TEST_DATABASE_URL` ou `STELE_TEST_MONGODB_URL` vers une base jetable dont le schéma est prêt. Les tests ajoutent, modifient et suppriment des enregistrements.

Lancez `bun run stele template add resource` pour copier les templates CRUD dans `.stele/templates/resource/`. Modifiez uniquement les fichiers utiles, par exemple `controller.ts.tpl`. Ces modèles sont distincts des composants individuels car le contrôleur doit exposer cinq actions.

### Créer un template local

Listez les modèles avec `bun run stele template list`. Pour adapter le contrôleur officiel, lancez `bun run stele template add controller` et modifiez `.stele/templates/controller/controller.ts.tpl`. Cette copie prend la priorité dans le projet. Conservez la classe exportée et sa méthode publique `index` pour l’enregistrement automatique.

Pour ajouter un type inédit, créez `.stele/templates/event/event.ts.tpl` avec ce contenu.

```text
export class {{name}} {
  readonly type = "{{kebab}}";
}
```

Lancez `bun run stele generate event UserCreated`. Le projet hexagonal reçoit `src/events/UserCreated.ts`. Le moteur remplace les variables `{{name}}`, `{{className}}`, `{{camel}}`, `{{kebab}}`, `{{table}}`, `{{token}}`, `{{architecture}}` et `{{persistence}}`. Une variable inconnue interrompt la génération.

## Modèles web

Les quatre modèles web ajoutent [Stele View](../view/) à Core. Les exemples utilisent `stele-core@1.2.0` et `stele-view@1.0.1`. Pour essayer l’agenda Vue, lancez les commandes suivantes.

```sh
bunx create-stele@1.3.0 agenda --template inertia-vue --package-manager bun --install
cd agenda
bun run dev
```

Ouvrez [l’agenda](http://127.0.0.1:4444/). Exécutez `bun run typecheck` puis `bun run test` dans le projet pour compiler les ressources du navigateur avant les tests.
