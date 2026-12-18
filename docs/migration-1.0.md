# Migrer de Stele 0.2.0 vers 1.0.1

Pour un projet 0.1, commencer par la [migration vers les classes](migration-0.2.0.md). Le générateur laisse les applications existantes intactes.

## Passer du cœur local 1.0.0 au paquet 1.0.1

Dans `package.json`, remplacer la dépendance au cœur sous scope par `"stele-core": "^1.0.1"` après publication, ou utiliser le chemin de l’archive locale avant publication. Remplacer le nom du module dans les imports, les réexports et les éventuels alias de test par `stele-core`. Exécuter `bun install`, versionner le nouveau fichier de verrouillage puis relancer le typage et les tests. Les classes et les signatures publiques restent identiques. Les projets créés avec `create-stele@1.0.1` utilisent déjà le nouveau nom.

## Vérifier les changements avant le déploiement

| Sujet | Action |
|---|---|
| Dépendances | Utiliser Bun 1.4.2 ou supérieur. Installer l’archive locale avec `bun add /chemin/stele-core-1.0.1.tgz` et versionner le verrouillage adapté au projet |
| Écoute HTTP | Le défaut passe de `0.0.0.0` à `127.0.0.1`. Dans un conteneur, définir `HOST=0.0.0.0` si le port doit être joignable depuis l’extérieur du conteneur |
| Composants | Remplacer les champs fléchés des points d’extension par des méthodes sur le prototype, y compris `acceptsTraffic()`. Garder les constructeurs sans acquisition réseau |
| Routes | Utiliser au plus 128 segments. Commencer les noms par une lettre ASCII ou un souligné, puis utiliser lettres, chiffres, tirets et soulignés. Supprimer les segments littéraux de navigation et les fragments |
| Validation | Fournir au moins un schéma Standard Schema V1 par classe de validation. Supprimer l’option `validator` des routes sans validation |
| Configuration | Corriger les origines CORS contenant un chemin et les politiques HTTP vides ou invalides. Injecter `ConfigService` via `static readonly inject` pour retrouver la configuration fournie à l’application |
| Délais | `startupTimeoutMs` vaut 30 000 ms et `shutdownTimeoutMs` 10 000 ms par défaut. Les arrêts peuvent échouer en présence de sondes ou de producteurs actifs. Attendre leur fin et rappeler `stop()` avant toute réutilisation |
| Distribution | Tous les imports publics viennent de `stele-core`. Les fichiers internes retirés de l’archive ne sont plus disponibles |

## Ajouter les commandes du CLI

Comparer le projet à un nouveau modèle généré avec `--template module --no-install`. Copier `inspect.ts`, les scripts `routes` et `openapi` et la configuration TypeScript utile. Ces commandes sont facultatives. Pour conserver son propre outillage, utiliser directement `const catalog = await app.inspect()` et `catalog.openApi({ title: "My API", version: "1.0.0" })`.

## Contrôler et revenir en arrière

Conserver l’archive précédente, le verrouillage et les paramètres de l’environnement. Exécuter le typage, les tests applicatifs, un appel métier, les sondes et un essai d’arrêt gracieux. Comparer les routes exposées au contrat attendu. En cas de régression, retirer l’instance de la rotation, remettre l’archive et la configuration précédentes puis retester les sondes et l’appel métier. Les migrations de données restent du ressort de l’application.
