# Stele 0.1.0 — audit technique du 17 décembre 2026

> Le nom du cœur a été actualisé en `stele-core` pour la 1.0.1. Les anciennes versions et les sous-chemins cités ici décrivent le projet à la date des essais.

> Rapport avant corrections. Les numéros de ligne désignent le répertoire de travail audité. Voir le [bilan des correctifs et les vérifications](verification.md).

**Décision recommandée — poursuivre les pilotes contrôlés et différer la qualification de production.** Le risque principal concerne le choix du handler et la fermeture de ressources pendant un travail encore actif. Six corrections sont prioritaires avant de stabiliser les contrats HTTP et le cycle de vie.

## Périmètre et méthode

Revue du répertoire de travail sur `feat/g1-http-contracts`, base `eea72e7`, changements locaux et fichiers non suivis inclus. Le commit seul ne reproduit donc pas cet état. La politique HTTP en cours de développement est évaluée telle qu'elle se comporte aujourd'hui.

J'ai pris comme cible une API Bun utilisant le cœur public et les projets générés par le CLI. La priorité tient compte de l'impact, du scénario nécessaire et de la possibilité de détecter le défaut avant déploiement. Les reproductions ciblées sont locales et ponctuelles. Les tests de non-régression proposés restent à écrire.

| Vérification sur Bun 1.4.2, Darwin 27.2.0 arm64 | Résultat observé |
|---|---|
| `bun run typecheck` | Succès des deux packages en TypeScript |
| `bun run test` avec ports locaux disponibles | 524/525 tests, 54/55 fichiers, 3,24 s. Le test de supervision PERF-01 R3 exige Darwin 27.0.0 |
| `bun run build` à la racine | Échec. Aucun des deux packages ne définit le script demandé |
| `bun run packages/core/scripts/verify-package.ts` | Succès de l'installation isolée, du typage consommateur, des contrôles HTTP, validation, logs, readiness et exemples |
| `bun run packages/create-stele/scripts/verify-scaffold.ts --packed-cli` | Succès des deux modèles et des trois scénarios de trafic, y compris les sorties dégradées attendues |
| `git diff --check` | Succès sur les changements suivis |

Le premier passage isolé empêchait les écoutes locales. Le bilan retient la relance avec ces écoutes autorisées. Les archives ont été vérifiées localement. Ni publication en registre, ni nouvelle campagne Docker, Redis ou PERF R6, ni audit des avis de sécurité des dépendances. Les tests réussis ne mesurent pas la couverture de code.

## Architecture et points solides

Le monorepo contient deux packages. [create-stele](../packages/create-stele/src/scaffold.ts) génère les projets `base` et `module`. [stele-core](../packages/core/index.ts) expose du TypeScript directement consommé par Bun. La [composition interne](../packages/core/composition/application.composition.ts) coordonne plus de phases que le code généré et ne figure pas dans les exports du package. Ses garanties ne se transmettent donc pas automatiquement au CLI.

1. Au démarrage, le [conteneur](../packages/core/DI/application-container.ts) assemble configuration, logger, intercepteur, politique HTTP et routeur. Le chargeur YAML associe des clés à des handlers ou construit des réponses déclaratives.
2. Le [Kernel](../packages/core/kernel.ts) ouvre le serveur Bun, borne le corps à 16 Kio maximum, suit les requêtes et expose les métriques sur une écoute locale optionnelle. Les refus précoces de transport peuvent précéder le traitement applicatif.
3. La requête traverse l'intercepteur d'erreurs, la politique HTTP, les middlewares et le routeur. [withValidation](../packages/core/http/validation.ts) permet de typer les sorties de schémas asynchrones. Le harnais en mémoire réutilise cette chaîne applicative.
4. Les modules déclarent leurs ressources. Le conteneur mutualise les acquisitions singleton, détecte les cycles et conserve la trace des nettoyages tardifs. Le Kernel suit aussi le travail explicitement attaché aux réponses.

Les meilleurs acquis sont les contrôles sur archives indépendantes, les tests de signaux et de rollback, les journaux qui évitent les chemins bruts et les messages d'exception arbitraires, ainsi que la distinction entre expiration d'un délai et fin réelle du travail. Les écarts ci-dessous apparaissent surtout quand ces mécanismes interagissent.

## P1 — à corriger avant stabilisation

### 1. Préserver la priorité des routes exactes

**Reproduit en mémoire.** Avec `GET /users` et `GET /users/*rest`, la requête `/users` sélectionne le wildcard. Même constat avec `/users/:id?`. Pour `/users/123`, inverser l'ordre de déclaration de `:id` et `:id?` change le gagnant. Le [comparateur](../packages/core/router/router.ts#L297) classe une fin de chemin en dessous d'un segment pouvant consommer zéro élément. Le [premier match](../packages/core/router/router.ts#L139) gagne.

**Impact.** Ajouter une route de repli peut détourner une requête existante vers un autre traitement. Les contrôles propres au handler initial ne s'exécutent alors plus.

**Correction et preuve.** Prioriser la correspondance exacte, puis le paramètre obligatoire, l'optionnel et le wildcard. Rejeter au chargement les ambiguïtés restantes si aucune règle stable ne les départage. Tester les deux ordres, la racine, le chemin de base et le repli HEAD.

### 2. Conserver le travail déclaré lors d'une réponse HEAD

**Reproduit via le conteneur applicatif.** Un handler GET renvoie un flux avec une promesse en attente enregistrée par `trackResponseWork`. GET conserve le suivi. HEAD renvoie bien un corps nul, mais le suivi disparaît et le flux source ne reçoit aucun appel à `cancel`. Le [routeur](../packages/core/router/router.ts#L111) reconstruit la réponse avant le [transfert applicatif](../packages/core/DI/application-container.ts#L167). Le [Kernel](../packages/core/kernel.ts#L277) peut donc déclarer la requête terminée trop tôt.

**Correction et preuve.** Conserver les métadonnées à chaque remplacement, annuler le corps écarté et suivre la fin de cette annulation. Couvrir HEAD explicite, repli GET et middleware. Sur une vraie écoute, vérifier que les ressources restent ouvertes jusqu'au règlement du producteur, même si HEAD est déjà revenu.

### 3. Empêcher un démarrage HTTP après une demande d'arrêt

**Reproduit avec le code du modèle, un vrai composite et un serveur simulé.** Un SIGTERM simulé pendant l'acquisition d'une ressource donne l'ordre suivant dans le [modèle module](../packages/create-stele/src/template.ts#L183) — début d'acquisition, arrêt HTTP, démarrage HTTP, fermeture de la ressource. L'arrêt réussi est mémorisé. Le processus peut continuer à servir avec une dépendance fermée. Le scénario suppose un module à démarrage asynchrone.

**Correction et preuve.** Marquer la demande d'arrêt dès le signal, vérifier cet état après `app.start()` et coordonner le démarrage du serveur avec l'arrêt. Tester SIGTERM et SIGINT pendant une acquisition suspendue dans un projet généré. Exiger zéro ouverture tardive, un seul nettoyage et une sortie naturelle.

### 4. Conserver les dépendances pendant un nettoyage lent

**Reproduit avec deux ressources du même composite.** A démarre avant B. B utilise A et met 3,1 s à s'arrêter. Après 3 s, la [boucle d'arrêt](../packages/core/modules/composite-application-module.ts#L122) lance l'arrêt de A alors que B travaille encore. Le témoin `hasPendingCleanup()` est vrai. La protection de la DI dans la composition ne protège pas deux ressources sœurs.

**Correction et preuve.** La solution simple consiste à conserver une chaîne de nettoyage séquentielle après expiration de l'attente publique. Elle retarde les ressources indépendantes si B reste bloquée. Un graphe explicite autoriserait davantage de parallélisme au prix d'une API plus complexe. Commencer par la chaîne et tester arrêt, rollback, rejet tardif et nouvelle tentative sans double fermeture.

### 5. Rendre la politique CORS cohérente sur toute la réponse

**Reproduit en mémoire.** Avec une origine autorisée et `credentials: false`, un handler qui fournit `Access-Control-Allow-Credentials: true` conserve cette valeur. La [politique](../packages/core/http/security-policy.ts#L93) copie les headers et ajoute les autorisations sans retirer celles qui contredisent la configuration. Sans Origin, les headers CORS fournis par le handler subsistent aussi. La politique n'ajoute `Vary: Origin` que pour une origine acceptée. Une réponse peut donc varier selon Origin sans le signaler systématiquement au cache.

**Correction et preuve.** Définir une seule autorité pour les headers CORS. Retirer les autorisations héritées que la politique contrôle, émettre seulement les valeurs permises, fusionner Vary sur toutes les variantes et préserver les autres headers. Tester succès, erreur, refus, preflight et absence d'Origin. La [double décoration](../packages/core/DI/application-container.ts#L163) peut être remplacée par une finalisation unique conservant le contexte du preflight.

**Arbitrage SEC-01.** Par défaut, un POST vers `http://local/ok` passe sans Origin et reçoit 403 avec `Origin: http://local`. Une liste explicite incluant l'origine publique est le choix le plus simple si ce refus est voulu. Une origine publique de référence configurée séparément faciliterait les projets web derrière proxy. Documenter et tester le choix avant de modifier ce comportement.

### 6. Rendre la vérification standard reproductible

Le [test de supervision](../packages/core/scripts/performance-confirmation-supervision.test.ts#L70) compare la machine au [contrat R3](../packages/core/scripts/performance-confirmation-environment.ts#L3) jusque dans la version du noyau, le modèle et la mémoire. L'échec intervient avant le scénario serveur. Le [script build](../package.json#L9) cible deux scripts absents.

**Correction et preuve.** Garder les contrôles stricts dans une commande de qualification dédiée et tester la supervision ordinaire avec un environnement injectable. Préserver les preuves historiques. Pour ce package TypeScript distribué en source, le plus simple est de remplacer le build vide par une commande de vérification des archives. Ajouter une CI sur clone propre avec installation gelée, typage, tests portables et contrôles empaquetés. Exiger une suite verte sur deux machines différentes et un refus explicite de la qualification stricte en cas d'écart.

## P2 — avant déploiement élargi

| Sujet | Action et critère de sortie |
|---|---|
| SEC-02 | Définir où sont appliqués les quotas et quels proxies sont de confiance. Pour un pilote derrière une passerelle gérée, commencer à la passerelle. Pour un usage autonome, borner la mémoire et l'expiration par processus. Tester saturation, expiration et absence de confiance implicite dans les en-têtes transmis. |
| OBS-01 | Les [métriques](../packages/core/services/metrics.ts#L1) utilisent un singleton global et une liste OIDC fixe. Deux applications partagent les compteurs et les routes métier tombent dans `other`. Injecter un registre par Kernel et utiliser les patterns enregistrés. Vérifier deux applications simultanées, des identifiants variables, les refus et les 404, sans hausse de cardinalité. |
| TYPE-01 | Les [params](../packages/core/router/definitions.ts#L3) sont un dictionnaire sans lien avec le chemin. Inférer les noms et l'optionalité pour les routes TypeScript. Garder une validation au chargement pour le YAML. Ajouter des tests de compilation positifs et négatifs sur archive. |
| Probes | Une [probe](../packages/core/services/readiness.ts#L1) résolue à `false` donne 200, reproduit et conforme au [contrat actuel](audit.md#L52). Montrer le rejet attendu dans le guide public ou ajouter un adaptateur booléen explicite. Tester les deux formes sans changer silencieusement les consommateurs existants. |
| Erreurs HTTP | Le [routeur](../packages/core/router/router.ts#L81) produit des erreurs 404/405 en JSON simple. Les exceptions applicatives utilisent Problem Details. Documenter ces différences ou migrer avec compatibilité en conservant Allow, HEAD et l'identifiant de requête. Distinguer les réponses de transport précoces. |

## P3 — performances et maintenance

**Mesure exploratoire locale.** Routes GET statiques `/items/N`, dernière route recherchée, même Request, réponse vide, 100 appels de chauffe puis médiane de cinq séries de 1 000 appels. Construction mesurée une fois par taille. Aucun réseau, middleware applicatif ou logger.

| Routes | Construction (ms) | Recherche et réponse (µs/appel) |
|---:|---:|---:|
| 10 | 0,67 | 1,89 |
| 100 | 3,61 | 2,53 |
| 500 | 38,21 | 16,62 |
| 1 000 | 105,88 | 35,56 |

Le routeur trie à chaque ajout et parcourt les routes à la recherche d'une correspondance. Pour de petites API, corriger la précédence en premier. Si les applications visées atteignent plusieurs centaines de routes, mesurer d'abord un tri groupé et un index par méthode et chemin statique. Comparer aussi les échecs et les chemins dynamiques. Ces chiffres ne prédisent ni le débit HTTP ni la latence en production.

- Vérifier le retrait de `ioredis` des dépendances d'exécution. Son import direct se trouve dans le [script de qualification Redis](../packages/core/scripts/verify-redis-readiness.ts#L1). Rejouer le test Redis et l'installation consommateur après déplacement.
- Placer l'installation, un exemple minimal et les limites actuelles en tête du [README](../README.md#L177). Déplacer les comptes rendus historiques vers les preuves liées. Distinguer la version de Bun réellement testée de la borne déclarée `>=1.0.0`.
- Séparer les scripts historiques de qualification des chemins de développement quotidiens sans modifier les fichiers gelés. Conserver un point d'entrée décrivant les campagnes reproductibles.

## Ordre de livraison proposé

Rétablir d'abord une suite portable et ajouter les reproductions P1. Corriger ensuite le routage, HEAD et les deux scénarios d'arrêt. Terminer SEC-01 avec la matrice CORS. Rejouer les deux contrôles sur archives après chaque lot. Reprendre enfin les tickets [SEC-02, OBS-01 et TYPE-01](suivi.md#L122) avant réévaluation de G1. Une décision de production restera conditionnée au déploiement et à la charge réels.
