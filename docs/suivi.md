# Suivi produit et gates — Stele

> Rebaseline du 5 octobre 2026, actualisée le 7 octobre 2026. « Présent dans le code » n'est pas « livré ». G0, clôturé le 6 octobre puis rouvert après régression, est réaccepté sur a7654c7 après qualification complète depuis clone propre (Bun 1.4.2, macOS arm64). Cette acceptation porte sur l'autonomie locale des artefacts, pas sur la publication registry ni la production. Voir l'[évaluation de maturité et marché](./evaluation-marche.md) pour le verdict, les preuves et les critères de progression.

## Tableau de décision

| Gate | Résultat utilisateur | Statut | Prérequis |
|---|---|---|---|
| G0 — Autonomie | Installer/importer core et CLI hors du dépôt | Accepté sur a7654c7 : clone propre, archives core/CLI et binaire qualifiés | Aucun |
| G1 — Contrats HTTP | Construire et tester une API prévisible | À faire | G0 |
| G2 — Qualification | Déployer, diagnostiquer et arrêter sous panne | À qualifier | G1 |
| G3 — Beta communauté | Contribuer et migrer sans aide privée | À faire | G0–G2 |
| G4 — Stable | Maintenir une API avec preuves et utilisateurs pilotes | Différé | G3 + retours |

Pas d'échéance engagée. Les mainteneurs doivent nommer responsables et capacité avant estimation. Plusieurs tâches peuvent avancer ensemble, mais un gate ne peut pas être déclaré vert avant ses prérequis.

## G0 — Distribution et extraction, P0

| ID | Travail | Acceptation vérifiable | Statut |
|---|---|---|---|
| PKG-01 | Retirer les dépendances applicatives `@/…` du core ; probes et guards injectables | Import de tous les exports sans source privée ; fixture sans DB/Redis/OIDC | Accepté : contrôle d'autonomie et consommateurs indépendants sur a7654c7 |
| PKG-02 | Déclarer dépendances runtime et tests ; maîtriser les alias internes | Installation frozen depuis clone propre ; test et typecheck verts sans ajout manuel | Accepté : installation frozen, tests/types et smokes depuis clone propre sur a7654c7 |
| PKG-03 | Définir archive publiable, exports, inclusion de licence et docs | Archive installée hors workspace ; chaque sous-chemin public importable | Accepté : exports, archives, licences et smokes indépendants sur a7654c7 |
| TEST-01 | Séparer tests core et intégrations de l'application d'origine | Unités sans Docker ; intégrations autonomes avec prérequis et commande dédiés | Accepté : suite core/CLI et intégrations autonomes vertes sur a7654c7 |
| CLI-01 | Tester les templates base/module et préserver le répertoire cible | Typecheck + HTTP smoke depuis archive ; refus d'écrasement ; sortie non nulle si install échoue | Accepté : binaire empaqueté, templates, refus d'écrasement, HTTP/signaux et tests d'échec d'installation sur a7654c7 |
| LEGAL-01 | Confirmer provenance et licence du code extrait | Ayants droit confirmés et LICENSE présent dans archives | Terminé |
| DI-01 | Garantir singleton concurrent et remplacement du provider | Factory appelée une fois pour résolutions simultanées ; politique de remplacement testée ; échec et retry définis | Terminé |

| SRV-01 | Rendre start/stop transactionnels et sérialisés | Port métriques occupé : aucun listener principal laissé ouvert ; start concurrent et stop pendant start testés | Terminé |

**Gate G0 :** une application indépendante peut installer, importer, démarrer, répondre et s'arrêter avec les seuls packages déclarés. Le smoke doit utiliser les artefacts candidats, pas des liens workspace.

## G1 — Contrats HTTP et expérience développeur, P1

| ID | Travail | Acceptation vérifiable | Statut |
|---|---|---|---|
| HTTP-01 | Erreurs typées + Problem Details RFC 9457 | Statuts connus, erreur inconnue expurgée, headers contractuels et tests pipeline | En revue |
| HTTP-02 | Stabiliser matching et composition middleware | Collisions, doublons, 404/405/HEAD, URL invalide, ordre et double `next` testés | En revue |
| TEST-02 | Harnais d'application en mémoire et overrides DI | Même pipeline que serveur, ressources fermées en succès/échec, exemple testé | En revue |
| VAL-01 | Validation Standard Schema avec inférence | Body/query/params/headers ; JSON invalide, 413/415, coercitions et tests de types | À faire |
| SEC-01 | Request ID, CORS et headers de sécurité | Preflight, credentials, origine refusée, valeur ID invalide et réponses d'erreur testés | À faire |
| SEC-02 | Quotas bornés et policy proxy explicite | Stockage expiré, IP non usurpable par header arbitraire, portée mémoire documentée | À faire |
| OBS-01 | Métriques indépendantes d'OIDC | Patterns issus du router ; cardinalité bornée ; 404/refus/500 ; migration des noms | À faire |
| TYPE-01 | Types routes TypeScript et API publique | Assertions de compilation pour params obligatoires/optionnels et handlers | À faire |

**Gate G1 :** une application exemple crée et teste une route validée, une erreur et un middleware avec un contrat documenté. La documentation n'importe aucune API cible non livrée.

## G2 — Production, P1

| ID | Travail | Acceptation vérifiable | Statut |
|---|---|---|---|
| DI-02 | Garantir les cycles concurrents et le nettoyage des acquisitions tardives | Cycle entre racines simultanées rejeté sans blocage ; dispose/réinscription pendant factory : ownership et fermeture testés | Accepté : cycles, acquisitions singleton/transient, remplacement, dispose partagé et mutations pendant arrêt testés ; revue indépendante et copie propre vertes |
| LIFE-01 | Ownership unique et rollback start/stop | Démarrage partiel, arrêt répété, erreurs multiples, ordre inverse et concurrence start/start/start-stop testés ; cleanup DI relié au propriétaire applicatif | Accepté : concurrence, rollback, retries et ownership DI de composition/harnais testés ; budgets et non-coopération réservés à LIFE-03 |
| LIFE-02 | Readiness réelle, récupération et budgets | Faux pendant startup/drain, 503 en panne, récupération, probes bornées | À qualifier |
| LIFE-03 | Annulation et drain sur réseau réel | SIGTERM/SIGINT en processus enfant, requête lente/stream, dépassement de budget et timer nettoyé | À qualifier |
| OBS-02 | Logs expurgés et corrélés | Fixtures token/cookie/PII ; erreur et request ID corrélés sans body sensible | À qualifier |
| PERF-01 | Charge et fault injection | Rapport reproductible latence/mémoire/saturation et récupération | À faire |
| OPS-01 | Exemple déployable et rollback | Image/exemple exécuté ; probes, arrêt, smoke et retour arrière prouvés | À faire |

**Gate G2 :** checklist [production](./production.md) satisfaite pour un scénario précis, rapport de preuve archivé. Aucun badge « production-ready » fondé sur la seule présence de méthodes stop/readiness.

## G3 — Communauté, P1/P2

| ID | Travail | Acceptation vérifiable | Statut |
|---|---|---|---|
| OSS-01 | CONTRIBUTING, SECURITY, modèles PR/issues et rôles | Canaux vérifiés, mainteneurs nommés, parcours contributeur exécutable | À faire |
| CI-01 | CI par PR et release candidate | Matrice Bun/plateformes annoncée ; unité/types/archive/scaffold ; intégrations séparées | À faire |
| DOC-01 | Getting started anglais et référence publique | Exemples testés ; 3 utilisateurs externes sur 5 autonomes en moins de 15 min | À faire |
| REL-01 | SemVer, changelog et migrations | Notes par package ; rupture explicitée ; archive candidate testée | À faire |
| PILOT-01 | Deux applications indépendantes | Retours d'exploitation documentés et blocages triés | À faire |

**Gate G3 :** beta publiable et supportable ; règles de maintenance effectivement appliquées, pas seulement rédigées dans un guide.

## G4 — Extensions, P2, non engagées

Les axes de l'audit initial sont conservés sans détourner l'effort des P0 :

- `@stele/openapi` : contrat de schéma et génération OpenAPI vérifiés ; pas de schema dérivé divergent du validateur.
- WebSockets natifs : upgrade, auth, backpressure, quotas, fermeture et pub/sub documentés/testés.
- Plugins PostgreSQL/Redis : lifecycle et probe via contrats publics, aucune importation privée dans core.
- CLI `generate module/handler`, `routes`, `dev/build` : usage validé avant développement ; pas de wrapper sans gain sur Bun.
- Tracing optionnel et écosystème : versionnement d'extensions et tests de compatibilité.

**Gate stable :** aucun P0 ouvert, G0–G3 acceptés, API publique revue, stratégie de migration et maintien explicite. Une version 1.0 ne suit pas automatiquement une liste de fonctionnalités cochée.

## Journal et preuves

### 2026-10-07 — Acceptation finale DI-02 et LIFE-01

- Finalisation à la demande utilisateur, avant LIFE-03. Register pendant dispose est désormais refusé sans mutation ; resolver échappé d'une factory terminée refusé pendant arrêt. Deux tests dédiés, dont un échec reproduit puis corrigé.
- Harnais : close coalescé, modules puis DI, cleanup poursuivi après erreurs, rollback incluant configureContainer et création de l'app. Huit tests ajoutés pour services acquis, callbacks/config échoués, agrégation et absence de double fermeture.
- Revue indépendante DI/composite/composition/harnais : cas bloquant trouvé et reproduit (factory transiente active acquérant un singleton pendant arrêt). Correction : toutes les factories engagées sont attendues, mais cache et disposers restent singleton uniquement. Test rouge/vert ajouté ; revue de suivi confirme le défaut résolu et aucun autre blocage identifié dans ce périmètre.
- Smoke de l'archive core étendu à `@stele/core/testing` : identité des exports, requête via harnais et singleton disposé exactement une fois malgré close concurrent.
- Qualification dans une copie temporaire propre de l'arbre courant basée sur 580b596, incluant les changements non commités, sans node_modules ni .git : installation frozen, 183/183 tests (23 fichiers), types des deux packages, smoke archive core et binaire CLI empaqueté réussis. Bun 1.4.2/macOS arm64 ; copie nettoyée. Ce n'est pas un clone de commit déjà figé.
- Critères revus et documentation alignée : **DI-02 et LIFE-01 acceptés** pour cycles, ownership, concurrence, rollback et transitions coopératives. G0 reste attaché à sa candidate a7654c7 ; aucune nouvelle qualification production.
- LIFE-03 n'est pas commencé : budgets runtime, annulation, opérations ne terminant pas et drain réseau restent ouverts, sans timeout ajouté pour masquer un cleanup inachevé.

### 2026-10-07 — Consolidation des transitions DI-02/LIFE-01

- Quatre tests DI ajoutés : dispose partagé et erreur identique, refus de nouvelle résolution pendant cleanup, dépendances d'une factory active autorisées pendant arrêt, acquisition rejetée sans interrompre les autres nettoyages. Trois échecs reproduits avant correction.
- Container.dispose coalescé ; nouvelles racines publiques refusées avec `Container is disposing`, dépendances des factories actives autorisées. Les acquisitions introduites par ces factories sont attendues avant le cleanup. Après arrêt terminé, les résolutions et retries sont autorisés.
- Six tests lifecycle supplémentaires (trois scénarios en modes composite/composition) : stop pendant startup échouée attend le rollback sans double fermeture ; retry après rollback ; start pendant stop échoué reçoit son erreur, puis retry explicite après fermeture terminée. Aucune modification lifecycle nécessaire pour ces six scénarios.
- Revue indépendante ciblée du container : aucun bug concret identifié dans ce périmètre. `bun run test` : 172/172 tests sur 23 fichiers ; typecheck des deux packages, archive core et binaire CLI empaqueté réussis sur l'arbre de travail, Bun 1.4.2/macOS arm64.
- DI-02 et LIFE-01 restent en revue. Aucun timeout, deadline de startup ou annulation ajouté : démarrage/acquisition non coopératifs et opérations tardives restent LIFE-03. Register pendant dispose et ownership du harnais restent hors de cette preuve.

### 2026-10-07 — LIFE-01 : concurrence et ownership de composition

- Huit tests rouges reproduisent start/start, échec partagé, stop pendant start et start pendant stop, sur CompositeApplicationModule et RuntimeApplication.
- Start/stop coalescés et sérialisés dans les deux couches. Un stop attend le démarrage ; un start demandé pendant stop attend le nettoyage. Rollback interne distinct pour ne pas attendre sa propre opération ; startup peut être retenté après échec et arrêt.
- Application composée : serveur puis ressources modules puis container DI nettoyés en arrêt et en rollback. Les erreurs n'interrompent pas les autres fermetures ; deux tests couvrent cleanup DI après échec des handlers et agrégation des erreurs des trois couches.
- Une ressource doit être possédée soit par un module soit par un disposer DI, jamais les deux. Le propriétaire applicatif utilise application.stop, pas container.dispose seul (qui n'arrête pas le serveur). Le container invalide ses caches après nettoyage ; les références déjà obtenues ne doivent pas être réutilisées après arrêt.
- `bun run test` : 162/162 tests sur 23 fichiers ; typecheck des deux packages, archive core et smoke binaire CLI empaqueté réussis sur l'arbre de travail (Bun 1.4.2/macOS arm64).
- LIFE-01 passe en revue, pas en qualification production : démarrage bloqué, opérations survivant aux deadlines et état après fermeture non coopérative restent LIFE-03. Aucun délai de startup ni annulation ajouté ; DI-02 reste en revue.

### 2026-10-07 — DI-02 : correction après validation du contrat

- L'utilisateur valide les trois règles proposées : rejet des cycles concurrents, attente des acquisitions engagées par dispose et ownership conservé après remplacement.
- Le container suit les dépendances entre promesses en cours, y compris les providers transients pour la détection de cycles ; les acquisitions singleton restent suivies indépendamment du cache. Les disposers des instances remplacées sont conservés, et dispose attend les acquisitions avant de collecter les fermetures.
- Ajout d'un contrôle de récupération après un cycle de trois racines et remplacement d'un provider. Cache, retry, partage singleton et anciens tests DI restent verts.
- `bun run test` : 152/152 tests, 22 fichiers ; `bun run typecheck` : deux packages verts. `bun run packages/core/scripts/verify-package.ts` et `bun run packages/create-stele/scripts/verify-scaffold.ts --packed-cli` réussis sur l'arbre de travail (Bun 1.4.2/macOS arm64).
- DI-02 passe en revue. Une factory qui ne termine pas peut désormais bloquer dispose : aucun budget runtime ou annulation ajouté. Résolutions nouvelles pendant dispose, dispose/dispose et orchestration du cleanup applicatif restent à qualifier avec LIFE-01/LIFE-03.

### 2026-10-07 — DI-02 : contrat proposé et tests de reproduction

- Ajout de `DI/__tests__/container-concurrency.test.ts` : cycle entre deux racines simultanées, contrôle positif de dépendance partagée et dispose pendant acquisition/cleanup avec promesses contrôlées. Le garde de 250 ms borne le test de blocage, pas le runtime.
- Test de remplacement existant modifié : ancienne et nouvelle instances doivent être nettoyées exactement une fois ; résultat de l'appelant initial et nouveau cache préservés. L'ancienne attente d'absence de disposal est explicitement remplacée par le contrat proposé dans `contrats-framework.md`.
- Tests DI ciblés : 48 réussis, 3 échoués sur 51. Reproductions : cycle ne termine pas, dispose termine avant acquisition, disposer de l'ancienne instance jamais appelé.
- Suite complète : 148 réussis, 3 échoués sur 151, 22 fichiers. Typecheck des deux packages réussi. Aucun changement de `container.ts`, aucun correctif runtime ni tests LIFE-01 dans cette étape.
- Phase TDD rouge attendue, contrat sous supervision. L'acceptation G0 reste attachée à a7654c7 ; l'arbre de développement courant n'est pas vert et ne doit pas être qualifié comme nouvelle candidate.

### 2026-10-07 — Réacceptation G0 sur candidate commitée

- Confirmation utilisateur complétée par une vérification agent depuis un clone `--no-local` temporaire sans node_modules, sur **a7654c7e2495c4643746535e345e7a6e4bdc4632**, Bun 1.4.2, macOS arm64.
- Commandes réussies : `bun install --frozen-lockfile`, `bun run test` (148/148, 21 fichiers), `bun run typecheck`, `bun run packages/core/scripts/verify-package.ts`, `bun run packages/create-stele/scripts/verify-scaffold.ts --packed-cli`. Tous les codes de sortie sont 0 ; copie temporaire nettoyée.
- Revue des preuves : imports publics et contrôle des sources privées, contenu/licences des archives, consommateurs hors workspace, identité Kernel/Server, binaire CLI installé, génération base/module, refus de cible existante, typecheck, HTTP et signaux vérifiés. L'échec d'installation est couvert séparément par les tests CLI de la suite.
- PKG-01/02/03, TEST-01 et CLI-01 acceptés ; LEGAL-01, DI-01 et SRV-01 conservent leur acceptation antérieure sur leur périmètre. **G0 réaccepté pour l'autonomie des artefacts locaux.**
- DI-02 est classé sous G2 avec LIFE-01 : extension de qualification concurrence/ownership, distincte du singleton nominal DI-01. Aucun de ces risques n'est déclaré corrigé ; DI-02/LIFE-01 sont la prochaine priorité technique.
- Limites inchangées : pas de publication registry, parcours npx/bunx registry ou npm/pnpm non qualifiés, aucune matrice multi-plateforme ni qualification production. Les preuves antérieures restent historiques ; les statuts courants sont ceux des tableaux.

### 2026-10-07 — Qualification du binaire CLI empaqueté

- Ajout du mode `--packed-cli` à `packages/create-stele/scripts/verify-scaffold.ts` et du script package `test:package`. Le mode source reste disponible.
- Archive CLI limitée à bin/src/README/LICENSE ; licence MIT et guide d'utilisation inclus. Contrôle automatique des fichiers requis et exclusion des répertoires de développement.
- `bun run packages/create-stele/scripts/verify-scaffold.ts --packed-cli` réussi avec Bun 1.4.2, macOS arm64, sur l'arbre de travail modifié basé sur e9dacb4 : installation du CLI depuis son archive dans un consommateur hors workspace, installation frozen, exécution du binaire local pour base/module.
- Génération avec `--no-install`, refus non nul d'une cible existante et manifest inchangé vérifiés ; seule la dépendance core est ensuite remplacée par l'archive candidate locale. Installation puis frozen, typecheck, HTTP et arrêt SIGTERM (base)/SIGINT (module) réussis.
- `bun run typecheck` et `bun run test` réussis : 148 tests sur 148. Les tests CLI existants couvrent séparément l'échec d'installation depuis les sources.
- Aucun package publié. npx/bunx depuis registry, installations npm/pnpm et autres plateformes non qualifiés. G0 reste en attente de revue et réacceptation globale ; production non qualifiée.

### 2026-10-07 — Qualification depuis clone propre après échec DNS

- Le premier essai utilisateur sur `e9dacb44a9e45a3a049dae0ac54cc56332e5256f` a réussi l'installation frozen, les 148 tests et les types ; les smokes ont été bloqués par `DNSResolveFailed` pendant les installations consommateurs.
- Nouvelle vérification exécutée par l'agent : accès HTTPS au registry npm réussi (HTTP 200), puis clone `--no-local` dans un dossier temporaire sans node_modules du dépôt. Même commit, Bun 1.4.2, macOS arm64.
- `bun install --frozen-lockfile`, `bun run test` (148/148, 21 fichiers) et `bun run typecheck` des deux packages réussis.
- `bun run packages/core/scripts/verify-package.ts` : archive, installation consommateur puis frozen, typecheck et smoke réussis.
- `bun run packages/create-stele/scripts/verify-scaffold.ts` : base/module, typecheck, HTTP et arrêt par signaux réussis. Toutes les commandes sont sorties avec code 0 ; copie temporaire nettoyée.
- L'erreur DNS n'est pas reproduite ; sa cause exacte n'est pas déterminée. Aucun changement de dépendances, lockfile ou configuration réseau effectué.
- La preuve clone propre de PKG-02 est acquise. Qualification du CLI empaqueté et revue globale encore nécessaires ; G0 reste en attente de réacceptation. Ces smokes ne constituent ni une publication registry ni une qualification production.

### 2026-10-07 — Synchronisation des tableaux après correction

- Les tableaux de maturité et G0 reflètent désormais les validations Kernel/Server réussies, au lieu de présenter les échecs initiaux comme actuels.
- PKG-01/02/03, TEST-01 et CLI-01 passent en revue sur les preuves consignées ci-dessous. G0 reste en attente de réacceptation ; installation frozen depuis clone propre et archive CLI restent à qualifier.
- Mise à jour documentaire uniquement, sans nouvelles validations runtime ; les baselines initiales restent conservées comme historique.

### 2026-10-07 — Alignement Kernel et compatibilité Server

- `Kernel`/`createKernelApp` et leurs types sont les noms canoniques ; ajout du sous-chemin `@stele/core/kernel`. Les noms Server et le sous-chemin `/server` restent des alias vers la même implémentation.
- Alias Vitest corrigés, test d'autonomie renforcé sur l'identité des exports, templates et exemples migrés vers Kernel.
- Harnais public conservé dans `testing/`, inclus dans l'archive ; whitelist DI/HTTP limitée aux sources pour exclure leurs tests imbriqués.
- `bun run test` : 148 tests réussis sur 148, 21 fichiers réussis. `bun run typecheck` : les deux packages passent.
- `bun run packages/core/scripts/verify-package.ts` : archive contrôlée, installation indépendante et frozen, typecheck et smoke HTTP réussis ; identité des alias Kernel/Server vérifiée hors workspace.
- `bun run packages/create-stele/scripts/verify-scaffold.ts` : templates base/module typecheckés et smokes HTTP/signaux réussis depuis une archive candidate.
- Ces preuves corrigent le blocage Server/Kernel ; G0 reste en attente de réacceptation globale et la qualification production n'est pas acquise.

### 2026-10-07 — Correction des tests et contrats de composition

- Les tests de composition utilisent désormais des modules et ressources explicitement injectés, sans attentes implicites Prisma/Redis/OIDC/Swagger. Le rollback ferme la même ressource injectée ; l'idempotence séquentielle reste vérifiée.
- La résolution des routes conserve uniquement `ROUTES_FILE` ou son défaut ; elle n'ajoute plus de fichiers health/documentation applicatifs. Les applications doivent déclarer ces fichiers et modules explicitement.
- Imports de types de composition rendus relatifs ; `KernelOptions` et le logger Stele remplacent les types hérités Server/Pino.
- `bun --bun vitest run packages/core/composition/__tests__` : 10 tests réussis sur 10. `bun run test` : 147 réussis, 1 échoué sur 148 ; l'échec restant concerne `@stele/core/server`.
- `bun run typecheck` échoue encore sur `./server` dans `index.ts` et `../server` dans le harnais de test. G0 reste rouvert ; aucun smoke d'archive effectué.

### 2026-10-07 — Évaluation de maturité et réouverture G0

- Ajout de l'[évaluation de maturité et adéquation au marché](./evaluation-marche.md), référence évolutive liée au présent suivi, sans deuxième backlog.
- Validation exécutée depuis la racine : `bun run test` donne 140 tests réussis et 9 échoués sur 149 ; 3 fichiers échouent sur 21.
- `bun run typecheck` échoue dans le core : références à `./server` et `../server` absentes, alias privés de composition et incompatibilités de types. Le CLI passe son typecheck.
- `bun run build` échoue faute de scripts correspondants dans les packages ; distribuer du TypeScript Bun reste possible, mais le parcours doit être cohérent.
- G0 et PKG-01/02/03/TEST-01 sont rouverts. CLI-01 doit être requalifié depuis les artefacts corrigés. Les preuves du 6 octobre restent historiques ; elles ne qualifient pas l'état courant.
- DI-02 ajouté pour les cycles entre résolutions racines concurrentes et les acquisitions terminant après dispose/réinscription. LIFE-01 précise les scénarios de concurrence et d'ownership.
- Les risques de concurrence sont issus de lecture statique, sans nouvelle reproduction dédiée. Aucun smoke d'archive, benchmark ou parcours registry exécuté dans cette revue ; aucun correctif runtime effectué.
- Réacceptation : tests et typecheck verts, commandes documentées cohérentes, puis exports et scaffolds vérifiés hors workspace depuis les archives core/CLI candidates.

### 2026-10-06 — Démarrage PKG-01, PKG-02 et TEST-01

- Suppression des imports applicatifs `@/…` et des alias internes `@stele/*` dans le core ; imports relatifs vérifiés par test de régression.
- `HealthModule` découplé de Prisma, Redis et OIDC : probes de readiness et de startup désormais injectables.
- Dépendances runtime `pino`, `pino-pretty` et `yaml` déclarées ; installation frozen locale sans changement.
- Tests applicatifs hérités sortis du package et préservés sous `tests/application-origin/` ; unités Bun sans Docker et smoke d'intégration des points d'entrée séparés par commandes dédiées.
- Preuve en copie propre sans `.git` ni `node_modules` : installation frozen, typecheck des deux workspaces, 65 tests unitaires et 2 tests d'intégration verts.
- PKG-01, PKG-02 et TEST-01 passent en revue après ces preuves automatisées.
- PKG-03 ajoute une whitelist d'archive, un `LICENSE`, un contrôle de tous les exports et `test:package` : l'archive candidate est installée hors workspace, typecheckée puis exercée par un smoke HTTP. Le ticket passe en revue ; publication registry non effectuée.
- CLI-01 refuse atomiquement une cible existante, conserve les fichiers générés si l'installation échoue et fournit un mode non interactif testable. Les templates base/module installent l'archive candidate, passent le typecheck, répondent sur HTTP et s'arrêtent respectivement via SIGTERM et SIGINT. Le ticket passe en revue.
- DI-01 coalesce les résolutions singleton concurrentes, retente après rejet et invalide explicitement le cache lors d'un réenregistrement sans laisser une ancienne résolution écraser la nouvelle.
- SRV-01 sérialise `start`/`stop`, traite `stop` pendant `start`, ferme le listener principal si le port métriques est occupé et permet un nouveau démarrage après cet échec. Les deux tickets passent en revue.
- Validation G0 complète : installation figée et typecheck des deux workspaces, 8 tests CLI, 69 tests unitaires core, 5 tests d'intégration, smokes des scaffolds base/module, smoke de l'archive et contrôle `git diff --check` réussis.

### 2026-10-06 — Clôture G0

- Le détenteur des droits confirme que Stele est du code original et autorise sa distribution sous licence MIT.
- `packages/core/LICENSE` est présent et inclus dans l'archive qualifiée ; LEGAL-01 est terminé sur cette déclaration du détenteur des droits.
- Tous les tickets G0 sont terminés. La publication sur un registry et la qualification production relèvent des gates suivants.

### 2026-10-06 — Démarrage G1 avec HTTP-01

- `HttpError` expose un contrat public typé avec statut 4xx/5xx, URI de type, titre, détail public, code stable et headers additionnels.
- `HttpErrorInterceptor` rend les erreurs typées et inconnues au format Problem Details RFC 9457, impose les headers contractuels et n'expose jamais le message d'une erreur inconnue.
- Les tests couvrent le pipeline router/middleware, les statuts invalides, les erreurs connues, le fallback Bun et l'expurgation. HTTP-01 passe en revue.
- Le router rejette désormais les routes dupliquées ou structurellement ambiguës pour une même méthode, fournit le fallback GET pour HEAD sans body et produit un header `Allow` déterministe.
- Les contrats 400/404/405, URL invalide, priorité des routes, ordre onion des middlewares et refus d'un double `next()` sont couverts. HTTP-02 passe en revue.
- `@stele/core/testing` fournit `createTestApplication` et `withTestApplication` sur le même container, router et intercepteur que le serveur, sans listener réseau.
- Les overrides DI interviennent avant résolution ; les ressources de modules sont fermées après succès, échec du callback ou échec de construction. L'exemple README et ces scénarios sont testés. TEST-02 passe en revue.

### 2026-10-05 — Revue produit et rebaseline documentaire

- Documentation initiale confrontée au dépôt réel ; qualification production retirée des promesses.
- Ajout de vision, contrats cibles, qualification et politique communautaire.
- Couplages privés, packaging et scaffold placés avant extensions.
- Baseline locale et import public consignés dans l'[audit](./audit.md).
- Revue technique indépendante intégrée : défauts singleton concurrent/remplacement et startup serveur ajoutés aux P0 ; protections existantes distinguées des garanties non prouvées.
- Aucun correctif runtime ni livraison de fonctionnalité effectué dans cette révision.

### 2026-10-05 — Historique initial

Monorepo core/CLI et documentation audit/suivi présents en version déclarée 0.1.0. L'extraction fournit du code et des tests, mais leur simple présence ne valide ni distribution ni production.

## Règle de mise à jour

Pour chaque ID : préciser responsable, état, dépendances et lien de preuve. Passer à « accepté » seulement après tests, documentation et revue ; ne pas transformer une proposition ou un test non exécutable en tâche livrée. Toute régression rouvre le ticket et le gate concernés en conservant les preuves historiques. À chaque revue de maturité, actualiser aussi le verdict et la baseline de l'[évaluation marché](./evaluation-marche.md), puis aligner les guides publics.
