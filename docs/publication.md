# Versions et publication de Stele

Chaque paquet suit sa propre version stable `X.Y.Z`. Une livraison GitHub et une demande de validation npm ne concernent qu’un seul paquet.

| Paquet | Manifeste | Exemple de tag | Environnement GitHub |
| --- | --- | --- | --- |
| `@stele/core` | [core](../packages/core/package.json) | `core-v1.0.1` | `npm-core` |
| `create-stele` | [create-stele](../packages/create-stele/package.json) | `create-stele-v1.0.0` | `npm-create-stele` |

## Contrôles sur GitHub

| Workflow | Déclenchement | Résultat |
| --- | --- | --- |
| [CI](../.github/workflows/ci.yml) | Pull request, push sur `main`, lancement manuel | Audit, types, lint, tests et installation des archives sous Linux et macOS. Linux teste aussi Atelier et Vigie avec Redis. |
| [Performance](../.github/workflows/performance.yml) | Lundi à 03 h 17 UTC ou lancement manuel | Charge sur les deux pilotes avec file bornée. Le mode `soak` ajoute 600 s par défaut, de 60 à 3 600 s sur demande. Les rapports restent disponibles 30 jours. |
| [Release](../.github/workflows/release.yml) | Tag sur un commit de `main` ou simulation depuis `main` | Vérification des deux consommateurs, de Docker, du retour arrière, des pilotes et des empreintes. Seul un push de tag crée une release publique sur GitHub avec un paquet et son fichier `SHA256SUMS`. |
| [Prepare npm approval](../.github/workflows/publish.yml) | Lancement manuel depuis `main` | Vérification de la release puis dépôt d’une seule version en attente sur npm avec OIDC. Un mainteneur décide de sa publication. |

Le workflow de performance s’exécute sous Linux ARM64 et utilise le disque temporaire monté sur `/mnt` quand le runner le fournit, sinon le répertoire temporaire standard. L’artefact `storage.txt` identifie le système de fichiers de la campagne. Les mesures d’Atelier incluent les écritures synchrones SQLite en mode WAL. Comparer les résultats sur des stockages similaires.

## Préparer une release

1. Modifier la version du seul paquet concerné et le journal des changements. Exécuter `bun install --lockfile-only` à la racine et vérifier le diff de `bun.lock`. La plage `stele.coreRange` du CLI désigne les versions du cœur compatibles avec les applications générées. La modifier uniquement si cette compatibilité évolue.
2. Exécuter `bun install --frozen-lockfile` puis `bun run release:local`. Le dossier de travail `dist/<version-du-cœur>/` regroupe les deux archives, chacune nommée selon son manifeste. Utiliser uniquement les fichiers énumérés dans `SHA256SUMS`. Pour les pilotes, voir [leur guide](../pilots/README.md).
3. Après intégration et succès de la CI, lancer **Release → Run workflow** sur `main` avec le tag envisagé pour une répétition sans création de tag ni de release. Vérifier les artefacts et le SHA-256 du paquet.
4. Pour une livraison autorisée, créer un tag sur le commit testé et pousser uniquement ce tag. Exemple pour le cœur en 1.0.1.

```sh
git tag -a core-v1.0.1 "${COMMIT:?Indiquer le commit vérifié}" -m '@stele/core 1.0.1'
git push origin refs/tags/core-v1.0.1
```

Le tag doit correspondre exactement au manifeste du paquet. Ne pas déplacer un tag publié. Corriger le paquet dans une nouvelle version. La release GitHub ne contacte pas npm pour publier.

## Première mise en place sur npm

Le [dépôt GitHub](https://github.com/progchris2/stele) est public. Les environnements `npm-core` et `npm-create-stele` acceptent uniquement la branche `main`. Les [règles GitHub pour les approbateurs](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments) dépendent de l’offre. Ici, l’approbation finale est assurée par la [publication différée de npm](https://docs.npmjs.com/staged-publishing/), avec double authentification. Aucun jeton npm permanent n’est requis dans GitHub.

Pour chaque paquet, vérifier les droits du compte npm et activer la 2FA. Le cœur nécessite des droits de publication dans le scope `@stele`. Pour le premier lancement du CLI, vérifier qu’une version du cœur compatible avec `stele.coreRange` est déjà installable depuis npm.

**Un nom npm encore inexistant nécessite une initialisation explicite.** npm crée immédiatement une version publique de réservation `0.0.0-stage` lors du premier dépôt. Attendre l’autorisation du propriétaire, télécharger depuis GitHub la seule archive visée et `SHA256SUMS` dans un dossier vide, comparer le SHA-256 avec le résumé du workflow, puis exécuter les commandes suivantes avec un compte habilité et npm 11.15 ou supérieur.

```sh
shasum -a 256 -c SHA256SUMS &&
  npm stage publish "./${ARCHIVE:?Indiquer le fichier tgz vérifié}" --access public --ignore-scripts --provenance=false
```

Inspecter le contenu de cette version sur npm et l’approuver individuellement avec la 2FA ou la rejeter. Avant le prochain dépôt automatisé, configurer dans les paramètres de chaque paquet un [Trusted Publisher GitHub Actions](https://docs.npmjs.com/trusted-publishers/) avec le propriétaire `progchris2`, le dépôt `stele`, le fichier `publish.yml` et l’environnement correspondant au tableau. Autoriser uniquement `npm stage publish`. Désactiver la publication directe et la gestion des dist-tags. Valider la nouvelle configuration dans les deux jours en l’utilisant pour une version autorisée. Le workflow désactive explicitement la provenance automatique npm avec `--provenance=false`.

## Déposer puis approuver une version

1. Contrôler le commit, le contenu de l’archive et son SHA-256 dans le résumé de **Release**. Ouvrir **Prepare npm approval → Run workflow** depuis `main`. Sélectionner `core` ou `create-stele`, renseigner le tag exact et les 64 caractères hexadécimaux du SHA-256.
2. Le workflow vérifie le tag et son appartenance à `main`, exclut les brouillons et préversions, puis reconstruit l’archive depuis le commit du tag. Il compare les octets, le manifeste de sommes et l’empreinte saisie. Seule l’archive vérifiée arrive dans le job disposant de la permission OIDC. Celui-ci vérifie à nouveau le SHA-256 et soumet la version à npm, sans exécuter les scripts du paquet.
3. Dans npm, examiner **une seule version** et confirmer avec la 2FA ou rejeter la demande. Vérifier ensuite `npm view <paquet>@<version> version`. Pour l’autre paquet, reprendre depuis sa propre release et faire une nouvelle demande.

En cas d’échec, consulter l’étape concernée. Une erreur 403 ou 404 nécessite de vérifier le compte, le scope, l’existence du paquet et la configuration OIDC. Ne pas remplacer cette vérification par un secret de publication directe.
