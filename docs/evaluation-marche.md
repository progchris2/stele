# Évaluation de maturité et adéquation au marché — Stele

> Dernière évaluation : **7 octobre 2026**. Référence de décision évolutive, fondée sur la documentation, le code présent et les validations locales. Les IDs et statuts de livraison restent exclusivement dans [suivi.md](./suivi.md).

## État courant — G0 réaccepté

Qualification finale sur **a7654c7e2495c4643746535e345e7a6e4bdc4632**, depuis clone propre, avec Bun 1.4.2 sur macOS arm64 : installation frozen, 148/148 tests, typecheck des deux packages, archive core et binaire CLI empaqueté réussis. G0 est réaccepté pour l'autonomie locale des artefacts. Publication registry, autres plateformes et production restent non qualifiées. DI-02/LIFE-01 sont désormais acceptés sur leur périmètre documenté ; LIFE-03 et le parcours G1 complet restent à traiter.

**Développement DI-02 — correction en revue :** après reproduction des trois risques et validation utilisateur du contrat, cycles concurrents et ownership des acquisitions sont corrigés. Suite : 152/152 tests, typecheck et smokes archive core/binaire CLI verts sur l'arbre de travail. Dispose attend les acquisitions engagées et conserve le nettoyage des instances remplacées. Budgets d'arrêt, appels nouveaux pendant dispose et orchestration LIFE-01 restent à qualifier. La preuve G0 depuis clone propre reste attachée à a7654c7.

**Développement LIFE-01 — en revue :** composite et composition sérialisent start/stop ; l'application composée ferme serveur, modules et DI même après erreurs. Huit reproductions de concurrence et deux tests de cleanup DI sont verts. Suite actuelle : 162/162 tests, types et smokes core/binaire CLI verts ; opérations non coopératives et budgets restent hors qualification.

**Acceptation finale DI-02/LIFE-01 :** 183/183 tests, types et smokes core/CLI réussis dans une copie propre de l'arbre courant. Revue indépendante et correction du cas transient acquérant une dépendance tardive, register refusé pendant dispose et ownership du harnais finalisé. Les deux tickets sont acceptés pour les transitions coopératives ; LIFE-03 n'est pas commencé. Les paragraphes DI/LIFE précédents et suivants sont des preuves intermédiaires, pas les statuts courants.

**Consolidation des transitions — historique :** dix tests supplémentaires couvrent dispose partagé, refus des nouvelles racines, dépendances de factories actives, acquisition échouée et transitions lifecycle après erreurs. Suite : 172/172 tests ; types et smokes core/CLI verts. DI-02/LIFE-01 restent en revue ; aucune deadline ni annulation nouvelle. Prochaine qualification : opérations non coopératives et drain réseau (LIFE-03).

## Historique des vérifications intermédiaires

Les paragraphes suivants décrivent les états successifs avant la réacceptation finale ; ils ne constituent pas le statut courant.

**Mise à jour après correction de la composition, le 7 octobre :** les 10 tests de composition passent. La suite complète donne désormais 147 réussites et 1 échec sur 148 tests (`@stele/core/server`). Le typecheck reste bloqué par les imports Server absents dans l'entrée publique et le harnais. Les imports privés et le type logger de composition ont été corrigés ; les routes health/documentation ne sont plus ajoutées implicitement. La baseline ci-dessous conserve les résultats de l'évaluation initiale ; voir le journal du suivi pour les nouvelles preuves. G0 reste rouvert.

**Dernière mise à jour technique, le 7 octobre — Kernel/Server :** les noms canoniques et les alias de compatibilité sont alignés. Les 148 tests et le typecheck des deux packages passent. Le smoke de l'archive core et les smokes des scaffolds base/module passent hors workspace. Le blocage Server/Kernel est corrigé ; les constats et baselines ci-dessous restent historiques, et les risques de lifecycle/ownership ainsi que la qualification production restent ouverts. Voir le journal du suivi pour les commandes et preuves.

**Qualification clone propre, le 7 octobre :** l'agent a reproduit sur `e9dacb44a9e45a3a049dae0ac54cc56332e5256f` l'installation frozen, les 148 tests, le typecheck et les smokes archive core/scaffolds, tous réussis. L'échec DNS rapporté par l'utilisateur n'est pas reproduit ; aucune modification des dépendances n'a été nécessaire. L'archive CLI reste à qualifier et G0 à réaccepter.

**Qualification du binaire CLI, le 7 octobre :** le nouveau mode `--packed-cli` installe l'archive dans un consommateur indépendant et lance le binaire local pour les deux templates. Contrôle d'archive, refus de cible existante avec manifest inchangé, installations frozen, typecheck, HTTP et signaux réussis sur macOS arm64/Bun 1.4.2. Les applications utilisent l'archive core locale candidate ; registry npx/bunx et npm/pnpm restent non qualifiés. G0 attend la revue globale.

## Verdict de référence

**La vision est pertinente, mais l'implémentation actuelle n'est pas encore au niveau d'une adoption professionnelle autonome en production.** Stele est un prototype technique avancé à consolider avant une alpha publique fiable.

Les fondations sont réelles : DI asynchrone, routing, modules, traitement d'erreurs, ressources, readiness, métriques et scaffolder. Le frein principal n'est pas le nombre de fonctionnalités : c'est l'écart entre garanties annoncées et comportements démontrés, désormais sur la concurrence du lifecycle, la propriété des ressources et le parcours HTTP validé/typé. Le blocage de l'API distribuée a été corrigé et son autonomie locale est qualifiée.

Cette évaluation n'est ni une étude d'adoption du marché, ni un benchmark concurrentiel, ni une certification de sécurité. Les risques issus de lecture statique sont distingués des échecs exécutés.

## Positionnement à valider

La proposition la plus crédible est : **une application Bun structurée, testable et exploitable, sans décorateurs, avec un démarrage et un arrêt prévisibles**.

Bun-native, modules et DI ne sont pas des différences suffisantes isolément. La valeur doit provenir de leur assemblage et de garanties opérationnelles démontrables.

| Alternative | Angle possible pour Stele | Preuve nécessaire |
|---|---|---|
| Hono | Organisation intégrée des modules, dépendances et ressources | Gain réel face à un assemblage de bibliothèques |
| Elysia | Lifecycle et ownership explicites | Robustesse sous panne et DX TypeScript convaincante |
| Fastify | Cadre applicatif Bun assumé | Distribution, intégrations et maintenance fiables |
| NestJS | Structure sans décorateurs avec Request/Response | Simplicité vérifiée sans perte des garanties nécessaires |

Comparaison qualitative de positionnements, sans audit des versions actuelles des concurrents ni affirmation de supériorité. Bun-only réduit le public accessible ; il doit rester un choix explicite, pas une compatibilité Node implicite.

## Baseline initiale historique — 2026-10-07

Commandes exécutées depuis la racine du dépôt :

| Commande | Résultat observé |
|---|---|
| `bun run test` | 149 tests : **140 réussis, 9 échoués** ; 21 fichiers : 18 réussis, 3 échoués |
| `bun run typecheck` | Échec du core : imports absents, alias privés et incompatibilités de types ; CLI réussi |
| `bun run build` | Échec : script `build` absent des deux packages ciblés |

Les échecs de tests concernent l'autonomie des entrées publiques et la composition. Aucun benchmark, test de charge, smoke d'archive ou parcours registry n'a été exécuté dans cette évaluation. Aucun correctif runtime n'a été effectué.

La distribution de TypeScript source pour Bun est un choix valide ; une compilation n'est pas obligatoire. En revanche, les commandes annoncées doivent fonctionner ou être retirées explicitement du parcours.

La baseline initiale a imposé la réouverture de G0 sans invalider les résultats du 6 octobre. Après corrections et qualification complète sur a7654c7, G0 est réaccepté ; ces échecs ne décrivent plus l'état courant.

## Forces observées

- **DI async** : cache singleton, coalescence concurrente, retry après échec, détection de cycles dans une chaîne et nettoyage inverse (`packages/core/DI/container.ts`). Les 48 tests DI passent dans cette baseline.
- **Routing** : paramètres, segments optionnels, wildcard terminal, priorité, collisions structurelles, 404/405 avec Allow, fallback HEAD et middlewares onion (`packages/core/router/router.ts`).
- **Exploitation anticipée** : limites de corps, délais de lecture, rollback du listener principal, probes mutualisées et filtrage des données sensibles.
- **Scaffolder prudent** : refus d'écrasement, écritures exclusives et nettoyage après échec de génération (`packages/create-stele/src/scaffold.ts`).
- **Vision disciplinée** : petit noyau, standards web, extensions différées et refus de promettre une performance supérieure sans mesure.

## Écarts prioritaires et preuves attendues

| Domaine | État actualisé au 7 octobre | Suivi | Preuves obtenues ou attendues |
|---|---|---|---|
| API publique et archive | Blocage corrigé et vérifié : exports canoniques Kernel et alias Server alignés ; `kernel.ts` et harnais public inclus, tests internes exclus | PKG-03 | Imports publics testés ; archive core installée, typecheckée et exercée hors workspace ; templates base/module validés depuis archive |
| Extraction et typage | Blocages corrigés et vérifiés : imports de composition relatifs, types Kernel/logger cohérents, attentes métier remplacées par modules injectés | PKG-01, PKG-02, TEST-01 | 148/148 tests et typecheck des deux packages verts ; contrôle d'imports privés réussi. Installation frozen et qualification complète core/CLI depuis clone propre sur a7654c7 ; revue G0 achevée |
| Lifecycle concurrent | Contrat accepté : composite/composition sérialisés, rollback/arrêt et retries testés ; cleanup DI de composition et harnais prouvé | LIFE-01 | Tests concurrence/ownership verts ; budgets non coopératifs et qualification réseau restent ouverts |
| Ownership DI | Trois risques reproduits puis corrigés : cycles concurrents, attente des acquisitions et cleanup des instances remplacées ; contrats acceptés, y compris dépendances singleton de factories transientes | DI-02, LIFE-01 | Tests DI verts, récupération après cycle et smokes réussis ; Composition, harnais, dispose concurrents et register pendant dispose testés ; budgets et opérations non coopératives restent LIFE-03 |
| Validation et inférence | Parcours complet params/query/body validés et types inférés non livré | VAL-01, TYPE-01 | Exemple consommateur et assertions de compilation |
| Contrats HTTP | Validation YAML partielle ; payload systématique incompatible avec statuts sans corps comme 204 | HTTP-02 | Rejet de configuration invalide au chargement et tests des réponses sans corps |
| Annulation et drain | Reconstruction de Request avec corps sans conservation du signal ; timeout ne signifie pas annulation | LIFE-03 | Tests réseau client lent, déconnexion, stream et opération tardive |
| Observabilité | Métriques orientées OIDC ; logs production parfois trop pauvres ; erreurs précoces non uniformes | OBS-01, OBS-02, SEC-01 | Corrélation de bout en bout avec champs sûrs et cardinalité bornée |
| Distribution et maintenance | Archives core/CLI qualifiées localement sur Bun 1.4.2/macOS arm64 ; automatisation CI, matrice de support et publication registry restent à préparer | CLI-01, CI-01, REL-01 | Gates automatisés sur artefacts et matrice de support explicite |

Les risques DI de cycle concurrent, de disposal pendant acquisition et d'instance remplacée ont été reproduits puis corrigés avec les tests DI-02. Les risques de concurrence du composite et de la composition ont aussi été reproduits puis corrigés avec les tests LIFE-01 ; les opérations tardives et la qualification réseau restent ouvertes. L'absence d'authentification, d'ORM ou de WebSockets natifs n'est pas en soi une vulnérabilité ni un obstacle : des intégrations explicites peuvent être préférables à un core plus large.

## Niveau d'usage recommandé

| Usage | Avis à la date de référence |
|---|---|
| Expérimentation personnelle | Adapté avec corrections et ruptures acceptées |
| Pilote accompagné | Envisageable : blocage de l'API publique corrigé ; limites de lifecycle/ownership à accepter explicitement |
| Alpha publique autonome | Validations core et scaffolds vertes ; binaire CLI installé depuis archive vérifié ; G0 accepté pour les artefacts locaux, publication/support public encore à préparer |
| API métier critique en production | Non recommandé actuellement |
| Alternative généraliste établie | Trop tôt : valeur utilisateur et maintenance non démontrées |

## Ordre de progression

1. **Préserver l'autonomie acquise** : maintenir les preuves G0 et automatiser tests/qualification des artefacts pour éviter les régressions.
2. **Prouver la différenciation** : lifecycle sérialisé, ownership unifié, cycles DI concurrents, annulation et acquisitions tardives.
3. **Achever le parcours développeur** : route TypeScript validée et inférée, erreurs cohérentes, overrides DI et tests fidèles.
4. **Qualifier l'exploitation** : charge, pannes, récupération, logs, métriques, déploiement et rollback.
5. **Valider la valeur** : deux applications pilotes indépendantes et sessions externes, conformément à la vision produit.

Reporter les extensions qui n'améliorent pas ces parcours. Une version plus petite et prouvée a davantage de valeur qu'une version plus riche mais incohérente.

## Protocole de mise à jour

À chaque revue de maturité ou candidate de release :

1. Dater la revue et identifier le commit ou l'artefact évalué lorsqu'il est disponible ; ne pas en inventer.
2. Exécuter les validations pertinentes et consigner commandes, résultats et limites. Pour une réacceptation de G0, ajouter les smokes des archives core/CLI hors workspace.
3. Mettre à jour les tickets et gates dans `suivi.md` uniquement. Une régression rouvre le ticket concerné ; une correction sans preuve reste en revue.
4. Réviser ici le verdict, le niveau d'usage et les écarts ; conserver les anciennes preuves dans le journal du suivi.
5. Aligner les README et guides publics sur le nouvel état. Ne pas déclarer production-ready sur la seule base de tests unitaires verts.
6. Consigner les retours des pilotes sans confondre objectifs d'adoption et résultats obtenus.

**Prochaine revue :** après qualification LIFE-03 ou progression du parcours G1 ; DI-02/LIFE-01 sont acceptés. Aucune date de livraison engagée.
