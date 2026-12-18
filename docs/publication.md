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
| [Prepare npm approval](../.github/workflows/publish.yml) | Lancement manuel depuis `main` | Vérification de la release puis dépôt d’une seule version en attente sur npm avec OIDC. Un mainteneur décide de sa publication. |

La charge s’exécute sous Linux ARM64 avec `bun run pilots:load --queue --smoke`. Atelier et Vigie reçoivent chacun 5 750 demandes en 20 secondes. Une perte, une erreur inattendue, un p95 supérieur à 50 ms, un p99 supérieur à 100 ms ou une incohérence des données bloque la livraison. Les [benchmarks OrbStack](../pilots/README.md#benchmarks-locaux-avec-orbstack) de stress et d’endurance restent locaux et facultatifs. Atlas a son propre profil de charge local, lancé avec `bun run benchmark:atlas`. Ces mesures n’ont aucun accès aux secrets de publication.

Le rapport `storage.txt` donne l’architecture, le nombre de processeurs et le système de fichiers de la campagne. Les mesures d’Atelier incluent les écritures synchrones SQLite en mode WAL.

## Préparer une release

Chaque paquet suit sa propre version stable `X.Y.Z`.

| Paquet | Manifeste | Exemple de tag | Environnement GitHub |
| --- | --- | --- | --- |
| `stele-core` | [core](../packages/core/package.json) | `core-v1.1.0` | `npm-core` |
| `create-stele` | [create-stele](../packages/create-stele/package.json) | `create-stele-v1.1.0` | `npm-create-stele` |
| `stele-view` | [stele-view](../packages/stele-view/package.json) | `stele-view-v1.0.0` | `npm-stele-view` |

1. Créer une branche à partir de `origin/develop`. Pour une version déjà livrée, augmenter la version du paquet concerné et actualiser le journal des changements. Lancer `bun install --lockfile-only` à la racine et vérifier le diff de `bun.lock`. La plage `stele.coreRange` du CLI indique la compatibilité des applications générées, indépendamment de la version du CLI.
2. Exécuter `bun install --frozen-lockfile` puis `bun run verify`. Pour une qualification complète, `bun run release:local` dépose les archives dans `dist/<version-du-cœur>/`. Chaque nom d’archive contient la version de son propre paquet. Consulter le [guide des pilotes](../pilots/README.md).
3. Ouvrir la PR de travail vers `develop`. Laisser les cases de livraison décochées. Après la CI, un collaborateur en écriture peut fusionner.
4. Ouvrir une nouvelle PR depuis le `develop` de Stele vers `main`. Cocher dans la description les paquets à livrer. Cet exemple prépare Stele View et le CLI. La version du cœur reste inchangée.

```markdown
- [ ] Release stele-core
- [x] Release stele-view
- [x] Release create-stele
```

Le contrôle **Release plan** relit la sélection à chaque modification de la description. Il exige au moins une sélection et refuse toute ligne de livraison cochée inconnue ou dupliquée, toute version invalide ou tout tag sélectionné déjà présent. Chaque case cochée nécessite son propre tag disponible.

Après réussite des contrôles, `progchris2` peut fusionner. Le workflow qualifie à nouveau le commit fusionné, vérifie le déploiement Docker et les pilotes puis crée les tags et les releases avec une archive et un fichier `SHA256SUMS` par paquet. Un échec de qualification ne crée aucun tag. En cas d’interruption ultérieure, relancer les jobs en échec de la même exécution. Le workflow vérifie que tout tag repris pointe sur le même commit.

Les règles GitHub interdisent de déplacer et de supprimer les tags `core-v*` et `create-stele-v*`. Ne pas créer ces tags manuellement. Un tag seul ne lance aucun workflow et ne permet pas de soumettre un paquet à npm. Pour répéter la qualification sans livraison, choisir **Release → Run workflow**, sélectionner **main** et fournir un tag candidat correspondant à son manifeste.

## Première livraison de Stele View

Avant la livraison, vérifier la protection contre la modification et la suppression de `stele-view-v*` et restreindre l’environnement `npm-stele-view` à `main`. Pour une première publication, suivre la procédure d’initialisation ci-dessous. Approuver Stele View séparément et vérifier que `stele-view@1.0.0` est installable avant de soumettre `create-stele@1.1.0`. Ses nouveaux modèles dépendent de `stele-view@^1.0.0`. Le rendu Twig et Inertia partagent la même archive.

## Première mise en place sur npm

Le [dépôt GitHub](https://github.com/progchris2/stele) est public. Les environnements `npm-core` et `npm-create-stele` acceptent uniquement la branche `main`. Les [règles GitHub pour les approbateurs](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments) dépendent de l’offre. Ici, l’approbation finale est assurée par la [publication différée de npm](https://docs.npmjs.com/staged-publishing/), avec double authentification. Aucun jeton npm permanent n’est requis dans GitHub.

Les noms publics `stele-core` et `create-stele` peuvent être gérés par un compte personnel. Aucune organisation npm n’est nécessaire. Vérifier les droits sur chaque nom et activer la 2FA.

**Migration vers la 1.0.1.** Conserver les tags GitHub 1.0.0. Si la demande `create-stele@1.0.0` figure encore sur npm, la rejeter avec la 2FA. Cette version génère des imports vers l’ancien paquet. Le nom `create-stele` a déjà été réservé. Traiter `stele-core@1.0.1` en premier, l’approuver sur npm puis vérifier `npm view stele-core@1.0.1 version` avant de soumettre `create-stele@1.0.1` séparément. Pour les livraisons suivantes du CLI, vérifier la disponibilité d’une version du cœur compatible avec `stele.coreRange`.

**Un nom npm encore inexistant nécessite une initialisation explicite.** npm crée immédiatement une version publique de réservation `0.0.0-stage` lors du premier dépôt. Attendre l’autorisation du propriétaire, télécharger depuis GitHub la seule archive visée et `SHA256SUMS` dans un dossier vide, comparer le SHA-256 avec le résumé du workflow, puis exécuter les commandes suivantes avec un compte habilité et npm 11.15 ou supérieur.

```sh
shasum -a 256 -c SHA256SUMS &&
  npm stage publish "./${ARCHIVE:?Indiquer le fichier tgz vérifié}" --access public --ignore-scripts --provenance=false
```

Inspecter le contenu de cette version sur npm et l’approuver individuellement avec la 2FA ou la rejeter. Avant le prochain dépôt automatisé, configurer dans les paramètres de chaque paquet un [Trusted Publisher GitHub Actions](https://docs.npmjs.com/trusted-publishers/) avec le propriétaire `progchris2`, le dépôt `stele`, le fichier `publish.yml` et l’environnement correspondant au tableau. Autoriser uniquement `npm stage publish`. Désactiver la publication directe et la gestion des dist-tags. Valider la nouvelle configuration dans les deux jours en l’utilisant pour une version autorisée. Le workflow désactive explicitement la provenance automatique npm avec `--provenance=false`.

## Déposer puis approuver une version

1. Contrôler le commit, le contenu de l’archive et son SHA-256 dans le résumé de **Release**. Ouvrir **Prepare npm approval → Run workflow** depuis `main`. Sélectionner `stele-core`, `stele-view` ou `create-stele`, renseigner le tag exact et les 64 caractères hexadécimaux du SHA-256.
2. Le workflow vérifie le tag et son appartenance à `main`, la release créée par GitHub Actions, sa PR de livraison, le compte qui l’a fusionnée et l’exécution du workflow `release.yml`. Il vérifie le nom et la version du paquet dans le commit du tag et refuse les deux archives antérieures au renommage. Il exclut les brouillons et préversions puis reconstruit l’archive depuis le commit du tag. Il compare les octets, le manifeste de sommes et l’empreinte saisie. Seule l’archive vérifiée arrive dans le job disposant de la permission OIDC. Celui-ci vérifie à nouveau le SHA-256 et soumet la version à npm, sans exécuter les scripts du paquet.
3. Dans npm, examiner **une seule version** et confirmer avec la 2FA ou rejeter la demande. Vérifier ensuite `npm view <paquet>@<version> version`. Pour chaque autre paquet, reprendre depuis sa propre release et faire une nouvelle demande.

En cas d’échec, consulter l’étape concernée. Une erreur 403 ou 404 nécessite de vérifier les droits du compte, l’existence du paquet et la configuration OIDC. Ne pas remplacer cette vérification par un secret de publication directe.
