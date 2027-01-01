# Branches, releases et publication de Stele

Les contributions partent de `develop`, la branche par défaut. Les deux branches permanentes exigent une pull request (PR), y compris pour le propriétaire. Les pushes directs, les pushes forcés et la suppression sont bloqués sur `develop` et `main`.

| Cible | Source | Qui peut fusionner | Contrôles obligatoires |
| --- | --- | --- | --- |
| `develop` | Branche de travail ou fork | Collaborateurs disposant de l’écriture | Qualité Linux et macOS, pilotes sur Linux, branche à jour |
| `main` | `progchris2/stele:develop` | `progchris2` uniquement | Même qualité, sélection des paquets et charge sur Atelier et Vigie |

Une branche de fork nommée `develop` est refusée pour `main`. Seule la fusion avec un commit de merge est autorisée sur `main` pour conserver les deux parents et l’historique de `develop`. Ne pas supprimer `develop` après la fusion.

## Contrôles sur GitHub

| Workflow | Déclenchement | Résultat |
| --- | --- | --- |
| [CI](../.github/workflows/ci.yml) | Push de branche, PR vers `develop` ou `main`, lancement manuel | Audit, types, lint, tests et installation des archives sous Linux et macOS. Sur Linux, les PR vérifient aussi les archives autonomes d’Atelier, Vigie et Atlas, avec un Redis éphémère pour Vigie. |
| [Performance](../.github/workflows/performance.yml) | PR de livraison, lundi à 03 h 17 UTC sur `develop`, lancement manuel sur `develop` ou `main` | Le contrôle obligatoire `Pilot load` teste Atelier et Vigie jusqu’à 400 req/s chacun avec une file bornée. Rapports conservés 30 jours. |
| [Release](../.github/workflows/release.yml) | PR vers `main`, fusion de la PR ou simulation depuis `main` | Validation de la sélection, puis qualification du commit fusionné et création d’un tag et d’une release publique par paquet retenu. |
| [Prepare npm approval](../.github/workflows/publish.yml) | Automatiquement sur `main` après création des releases sélectionnées, ou manuellement pour une reprise | Vérification de la release puis dépôt d’une seule version en attente sur npm avec OIDC. Pour un nouveau nom de persistance ou d’outillage, le workflow signale l’initialisation manuelle. |

La charge s’exécute sous Linux ARM64 avec `bun run pilots:load --queue --smoke`. Atelier et Vigie reçoivent chacun 5 750 demandes en 20 secondes. Une perte, une erreur inattendue, un p95 supérieur à 50 ms, un p99 supérieur à 100 ms ou une incohérence des données bloque la livraison. Les [benchmarks OrbStack](../pilots/README.md#benchmarks-locaux-avec-orbstack) de stress et d’endurance restent locaux et facultatifs. Atlas a son propre profil de charge local, lancé avec `bun run benchmark:atlas`. Ces mesures n’ont aucun accès aux secrets de publication.

Le rapport `storage.txt` donne l’architecture, le nombre de processeurs et le système de fichiers de la campagne. Les mesures d’Atelier incluent les écritures synchrones SQLite en mode WAL.

## Publication de Core 1.2.0

Le 27 décembre 2026, [Stele Core 1.2.0](https://github.com/progchris2/stele/releases/tag/core-v1.2.0) a été publié après `stele-scheduler`, `stele-migrations` et `@progchris/stele-cli` en version 0.1.0. Le CLI utilise la clé GitHub `stele-cli` et l’archive `progchris-stele-cli-0.1.0.tgz`. Le nom sans scope sur npm appartient à un autre projet.

Le générateur [create-stele 1.3.0](https://www.npmjs.com/package/create-stele/v/1.3.0) fournit désormais le modèle hexagonal. Pour les extensions facultatives Auth, Upload et Redis, vérifier les protections de tags et les environnements avant publication. Le contrôle préalable vérifie le dépôt et le mainteneur de chaque paquet existant. Les essais Redis des pilotes utilisent une instance isolée.

## Préparer une release

Chaque paquet suit sa propre version stable `X.Y.Z`.

| Paquet | Manifeste | Exemple de tag | Environnement GitHub |
| --- | --- | --- | --- |
| `stele-scheduler` | [stele-scheduler](../packages/stele-scheduler/package.json) | `stele-scheduler-v0.1.0` | `npm-stele-scheduler` |
| `stele-migrations` | [stele-migrations](../packages/stele-migrations/package.json) | `stele-migrations-v0.1.0` | `npm-stele-migrations` |
| `@progchris/stele-cli` | [stele-cli](../packages/stele-cli/package.json) | `stele-cli-v0.1.0` | `npm-stele-cli` |
| `stele-auth` | [stele-auth](../packages/stele-auth/package.json) | `stele-auth-v0.1.0` | `npm-stele-auth` |
| `stele-upload` | [stele-upload](../packages/stele-upload/package.json) | `stele-upload-v0.1.0` | `npm-stele-upload` |
| `stele-redis` | [stele-redis](../packages/stele-redis/package.json) | `stele-redis-v0.1.0` | `npm-stele-redis` |
| `stele-core` | [core](../packages/core/package.json) | `core-v1.2.0` | `npm-core` |
| `create-stele` | [create-stele](../packages/create-stele/package.json) | `create-stele-v1.3.0` | `npm-create-stele` |
| `stele-view` | [stele-view](../packages/stele-view/package.json) | `stele-view-v1.0.0` | `npm-stele-view` |
| `stele-database` | [stele-database](../packages/stele-database/package.json) | `stele-database-v0.1.0` | `npm-stele-database` |
| `stele-orm` | [stele-orm](../packages/stele-orm/package.json) | `stele-orm-v0.1.0` | `npm-stele-orm` |
| `stele-mongodb` | [stele-mongodb](../packages/stele-mongodb/package.json) | `stele-mongodb-v0.1.0` | `npm-stele-mongodb` |

Les trois extensions de persistance sont disponibles sur npm en version 0.1.0. Les rapports de [Database](preparation-stele-database-0.1.0.md), de [l’ORM](preparation-stele-orm-0.1.0.md) et de [MongoDB](preparation-stele-mongodb-0.1.0.md) documentent leurs premières livraisons.

Les nouveaux paquets d’outillage sont des candidats à la publication. Pendant la transition, `stele-core` conserve le binaire `stele` et ses points d’entrée de compatibilité. Bun remplace chaque dépendance `workspace:*` par la version exacte du paquet dans l’archive. Si plusieurs versions changent, préparer les nouvelles versions des paquets qui doivent en bénéficier et [approuver les dépendances en premier](#approbation-sur-npm).

1. Créer une branche à partir de `origin/develop`. Pour une version déjà livrée, augmenter la version du paquet concerné et actualiser le journal des changements. Lancer `bun install --lockfile-only` à la racine et vérifier le diff de `bun.lock`. La plage `stele.coreRange` du CLI indique la compatibilité des applications générées, indépendamment de la version du CLI.
2. Exécuter `bun install --frozen-lockfile` puis `bun run verify`. Pour une qualification complète, `bun run release:local` dépose les archives dans `dist/<version-du-cœur>/`. Chaque nom d’archive contient la version de son propre paquet. Consulter le [guide des pilotes](../pilots/README.md).
3. Ouvrir la PR de travail vers `develop`. Laisser les cases de livraison décochées. Après la CI, un collaborateur en écriture peut fusionner.
4. Ouvrir une nouvelle PR depuis le `develop` de Stele vers `main`. Cocher dans la description les paquets à livrer. La [livraison de create-stele 1.2.0](preparation-create-stele-1.2.0.md) a ainsi sélectionné uniquement `create-stele`.

```markdown
- [ ] Release stele-scheduler
- [ ] Release stele-migrations
- [ ] Release @progchris/stele-cli
- [ ] Release stele-auth
- [ ] Release stele-upload
- [ ] Release stele-redis
- [ ] Release stele-core
- [ ] Release stele-view
- [x] Release create-stele
- [ ] Release stele-database
- [ ] Release stele-orm
- [ ] Release stele-mongodb
```

Le contrôle **Release plan** relit la sélection à chaque modification de la description. Il exige au moins une sélection et refuse toute ligne de livraison cochée inconnue ou dupliquée, toute version invalide ou tout tag sélectionné déjà présent. Chaque case cochée nécessite son propre tag disponible.

Après réussite des contrôles, `progchris2` peut fusionner. Le workflow qualifie à nouveau le commit fusionné, vérifie le déploiement Docker et les pilotes puis crée les tags et les releases avec une archive et un fichier `SHA256SUMS` par paquet. Un échec de qualification ne crée aucun tag. En cas d’interruption ultérieure, relancer les jobs en échec de la même exécution. Le workflow vérifie que tout tag repris pointe sur le même commit.

La [règle GitHub des tags de livraison](https://github.com/progchris2/stele/settings/rules/29859427) interdit de déplacer et de supprimer les tags `core-v*`, `stele-view-v*`, `create-stele-v*`, `stele-database-v*`, `stele-orm-v*` et `stele-mongodb-v*`. Ne pas créer ces tags manuellement. Un tag seul ne lance aucun workflow. Pour répéter la qualification sans livraison ni demande npm, choisir **Release → Run workflow**, sélectionner **main** et fournir un tag candidat correspondant à son manifeste.

Avant la première livraison des outils et des extensions, vérifier que la protection des tags couvre aussi `stele-scheduler-v*`, `stele-migrations-v*`, `stele-cli-v*`, `stele-auth-v*`, `stele-upload-v*` et `stele-redis-v*`. Vérifier les six nouveaux environnements GitHub du tableau et la disponibilité des noms sur npm. Le dépôt ne configure pas ces paramètres externes.

### Qualifier les paquets de persistance

La CI Linux et la qualification de livraison lancent `bun run test:persistence`. Le [script Docker](../packages/create-stele/scripts/verify-persistence.sh) attend que les serveurs et le primaire MongoDB soient prêts. Les tests de migration disposent de bases distinctes. Les ports éphémères écoutent uniquement sur la boucle locale. Exécuter `bun run test:persistence --measure` pour reproduire les contrôles de la [revue](revue-persistance-2026-12-19.md) et les mesures.

La commande `bun run release:local` fabrique les douze archives, vérifie leurs versions, les installe et les audite. Elle teste une installation npm de l’ORM avec les archives locales de Core et Database et leurs dépendances. Le générateur `create-stele` empaqueté crée aussi une application avec `--with orm,mongodb,view`. Le contrôle vérifie les plages de versions, installe les archives locales dans une copie temporaire, exécute les tests sans serveur de base de données et compile les imports des quatre extensions. Les simulations GitHub suivent ce parcours sans distribution.

Après la qualification locale, exécuter les contrôles selon la cible. Un échec du contrôle de livraison bloque la création des tags de la sélection.

| Ordre | Cible | Contrôle |
| --- | --- | --- |
| 1 | `stele-database` | `bun packages/create-stele/scripts/verify-extensions.ts database` installe l’archive SQL avec le Core public et exécute le consommateur SQLite. |
| 2 | `stele-orm` | Après `bun run release:local`, exécuter `bun packages/create-stele/scripts/verify-orm-peers.ts`. Le script installe l’archive ORM avec Core et Database depuis npm, vérifie les versions, puis exécute le consommateur SQLite dans ce projet isolé. |
| Indépendant de l’ORM | `stele-mongodb` | Qualifier séparément la connexion authentifiée avec TLS et la bascule entre primaires. |
| Dernier | `create-stele` 1.3.0 | `bun packages/create-stele/scripts/verify-extensions.ts registry` teste cinq projets isolés avec les dépendances publiées, sans substitution de versions. |

Le [contrôle des extensions](../packages/create-stele/scripts/verify-extensions.ts) utilise npm avec vérification stricte des dépendances homologues et scripts d’installation désactivés. En mode `registry`, il vérifie dans chaque `package-lock.json` que les dépendances Stele proviennent du registre public. Il teste SQL, ORM avec SQL, MongoDB, leur cohabitation avec View, puis le modèle hexagonal. Le workflow impose ce contrôle avant de créer le tag du CLI. Une simulation GitHub utilise uniquement les archives locales pour ces dépendances.

## De la fusion à la demande npm

1. Une fois toutes les releases sélectionnées créées, le job `dispatch` relit les archives qualifiées et contrôle leurs empreintes. Il appelle `publish.yml` sur `main` une fois par paquet avec le nom, le tag et le SHA-256. GitHub [autorise cet événement explicite](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow) avec `GITHUB_TOKEN`. Ce job est le seul à recevoir `actions: write`. Il ne récupère pas le code du dépôt.
2. Dans **Prepare npm approval**, `verify` vérifie le tag, le commit de fusion, la PR, le compte qui l’a fusionnée, le workflow de release, le manifeste et les empreintes. Il reconstruit le paquet et compare les octets à ceux de la release. Il ne dispose pas de l’autorisation OIDC.
3. Pour les paquets de persistance et d’outillage, ainsi que pour Auth, Upload et Redis, `verify` consulte le registre npm après avoir validé l’archive. Une réponse HTTP 404 laisse l’archive disponible, signale la [première soumission manuelle](#initialisation-dun-nouveau-nom) dans le résumé et ignore `stage`. Une erreur réseau ou un autre statut que 200 ou 404 interrompt le workflow.
4. Pour un paquet existant, le job `stage` télécharge uniquement l’archive vérifiée. Il contrôle à nouveau le SHA-256 et exécute `npm stage publish` sans scripts. Seul ce job dispose de `id-token: write`. Vérifier le résultat de **chaque** exécution de **Prepare npm approval**. Le succès de **Release** confirme l’envoi des déclenchements.

## Configuration OIDC

Chaque environnement GitHub du tableau doit accepter uniquement la branche `main`. L’approbation finale est assurée par la [publication différée de npm](https://docs.npmjs.com/staged-publishing/), avec double authentification. Aucun jeton npm permanent n’est requis dans GitHub.

Dans **Settings → Trusted publishing** de chaque paquet, vérifier le propriétaire `progchris2`, le dépôt `stele`, le nom de fichier `publish.yml` sans répertoire et l’environnement du tableau. Autoriser uniquement `npm stage publish`. Laisser désactivées la publication directe et la gestion des dist-tags. La configuration doit correspondre exactement au nom de l’environnement GitHub, y compris pour `npm-core`.

Avec npm 12.0.1 et un compte mainteneur, consulter les liens existants avec `npm trust list <paquet>`. Exécuter uniquement la commande correspondant au lien manquant. Valider les demandes de double authentification dans npm.

```sh
npm trust github stele-scheduler --repository=progchris2/stele --file=publish.yml --environment=npm-stele-scheduler --allow-stage-publish --no-allow-publish
npm trust github stele-migrations --repository=progchris2/stele --file=publish.yml --environment=npm-stele-migrations --allow-stage-publish --no-allow-publish
npm trust github stele-auth --repository=progchris2/stele --file=publish.yml --environment=npm-stele-auth --allow-stage-publish --no-allow-publish
npm trust github stele-upload --repository=progchris2/stele --file=publish.yml --environment=npm-stele-upload --allow-stage-publish --no-allow-publish
npm trust github stele-redis --repository=progchris2/stele --file=publish.yml --environment=npm-stele-redis --allow-stage-publish --no-allow-publish
npm trust github @progchris/stele-cli --repository=progchris2/stele --file=publish.yml --environment=npm-stele-cli --allow-stage-publish --no-allow-publish
npm trust github stele-core --repository=progchris2/stele --file=publish.yml --environment=npm-core --allow-stage-publish --no-allow-publish
npm trust github stele-view --repository=progchris2/stele --file=publish.yml --environment=npm-stele-view --allow-stage-publish --no-allow-publish
npm trust github create-stele --repository=progchris2/stele --file=publish.yml --environment=npm-create-stele --allow-stage-publish --no-allow-publish
npm trust github stele-database --repository=progchris2/stele --file=publish.yml --environment=npm-stele-database --allow-stage-publish --no-allow-publish
npm trust github stele-orm --repository=progchris2/stele --file=publish.yml --environment=npm-stele-orm --allow-stage-publish --no-allow-publish
npm trust github stele-mongodb --repository=progchris2/stele --file=publish.yml --environment=npm-stele-mongodb --allow-stage-publish --no-allow-publish
```

[Chaque nouvelle configuration expire après deux jours sans première utilisation réussie](https://docs.npmjs.com/trusted-publishers/#trusted-publisher-configuration-expiry). La créer au plus près de la livraison correspondante. Un lien expiré doit être supprimé puis recréé. Une exécution locale et une simulation ne valident pas la relation avec GitHub Actions.

### Initialisation d’un nouveau nom

**Un nom npm encore inexistant nécessite une initialisation explicite.** [npm crée immédiatement une version publique de réservation](https://docs.npmjs.com/staged-publishing/) `0.0.0-stage` lors du premier dépôt. Attendre l’autorisation du propriétaire, télécharger depuis GitHub la seule archive visée et `SHA256SUMS` dans un dossier vide, comparer le SHA-256 avec le résumé du workflow, puis exécuter les commandes suivantes avec un compte habilité et npm 11.15 ou supérieur.

```sh
shasum -a 256 -c SHA256SUMS &&
  npm stage publish "./${ARCHIVE:?Indiquer le fichier tgz vérifié}" --access public --ignore-scripts --provenance=false
```

Examiner et approuver séparément cette première version dans npm. Configurer ensuite le lien GitHub Actions pour la prochaine livraison.

## Approbation sur npm

1. Ouvrir **Staged Packages** dans npm. Actualiser la page une fois la validation automatique terminée. Comparer le nom, la version, le tag et l’archive au résultat de **Release**. Au besoin, utiliser `npm stage list` puis `npm stage download <id>` dans un dossier vide pour vérifier le SHA-256.
2. Approuver ou rejeter chaque version individuellement avec la 2FA. Pour la première livraison des outils, approuver **`stele-scheduler` → `stele-migrations` → `@progchris/stele-cli` → `stele-core`**. À chaque étape, vérifier avec `npm view <paquet>@<version> version` que la version exacte attendue est disponible avant d’approuver le paquet qui l’utilise. Approuver ensuite View et les extensions concernées, puis `create-stele` après vérification des dépendances des modèles.
3. Si une demande manque, vérifier son exécution **Prepare npm approval** et la file npm avant toute relance. Pour `ENEEDAUTH`, contrôler les champs du lien OIDC, ses permissions et son éventuelle expiration. Ne pas ajouter de secret npm permanent.
4. Si l’archive vérifiée est encore disponible, relancer uniquement le job en échec. Sinon, lancer **Prepare npm approval → Run workflow** sur `main`, sélectionner le paquet et fournir son tag et les 64 caractères hexadécimaux du SHA-256 du résumé de **Release**. Ne pas relancer une version en attente ou déjà publiée.
