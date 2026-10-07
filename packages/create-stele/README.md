# create-stele

CLI de génération d'applications Stele. **Bun est requis pour exécuter le CLI et les applications**, même si npm/pnpm est choisi pour installer les dépendances. La version 0.1.0 n'est pas qualifiée production ; publication registry non vérifiée.

```sh
bunx create-stele my-app --template base --package-manager bun --install
```

Templates : `base` (health) et `module` (health et module hello). Options : `--template base|module`, `--package-manager bun|npm|pnpm`, `--install` ou `--no-install`. Sans options complètes, le CLI propose des questions interactives.

Une cible existante est refusée sans écrasement. Avec `--no-install`, exécuter l'installation dans le projet généré avant `bun run dev`. Une installation échouée conserve les fichiers générés pour permettre une reprise.

## Qualification locale avant publication

Depuis la racine du dépôt :

```sh
bun run packages/create-stele/scripts/verify-scaffold.ts --packed-cli
```

Ce mode empaquette core et CLI, contrôle le contenu de l'archive CLI, installe son binaire hors workspace, génère les deux templates et vérifie le refus d'écrasement. Seule la dépendance core des projets générés est remplacée par l'archive locale candidate, puis installation, typecheck, HTTP et arrêt SIGTERM/SIGINT sont vérifiés.

Les dépendances peuvent être téléchargées depuis le registry. Cette qualification ne prouve pas les parcours npx/bunx depuis un registry, les installations npm/pnpm ou les autres plateformes.

Licence MIT ; texte inclus dans l'archive.
