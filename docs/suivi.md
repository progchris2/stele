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
| LIFE-02 | Readiness réelle, récupération et budgets | Faux pendant startup/drain, 503 en panne, récupération, probes bornées | Accepté sur périmètre étroit — 2026-10-07 : audit de clôture sans écart requis sur les critères exacts ; archive publique/probes synthétiques (54 assertions) et adaptateur source Redis réel qualifiés séparément en r2 ; admission explicite, 503/récupération et bornes raw. Observation connexion/reconnect étroite, pas fuite exhaustive ; DB/déploiement non qualifiés. Validation globale finale parent réussie le 2026-10-07 : 295 tests/35 fichiers à 22:46:47 (3,37 s), types et smokes core/CLI verts ; baseline historique 288/34, helper cleanup 7 tests réussis |
| LIFE-03 | Annulation et drain sur réseau réel | SIGTERM/SIGINT en processus enfant, requête lente/stream, dépassement de budget et timer nettoyé | Accepté sur périmètre — 2026-10-07 : audit indépendant sans écart requis ; preuves source + scaffold module empaqueté instrumenté ; helper timer directement asserté, polling Kernel inspecté seulement ; référence parent 273 tests/32 fichiers et JSON archivé, sans acceptation G2 |
| OBS-02 | Logs expurgés et corrélés | Fixtures token/cookie/PII ; erreur et request ID corrélés sans body sensible | En cours : tranche source inspectée, validation globale finale parent réussie : 317 tests/36 fichiers à 23:06:26 (3,29 s), types et smokes core/CLI verts ; qualification dédiée des logs archivée absente, pas d'acceptation complète |
| PERF-01 | Charge et fault injection | Rapport reproductible latence/mémoire/saturation et récupération | À faire |
| OPS-01 | Exemple déployable et rollback | Image/exemple exécuté ; probes, arrêt, smoke et retour arrière prouvés | À faire |

**Qualification en cours : OBS-02**, fixtures tokens/cookies/PII et corrélation erreur/request ID sans body sensible. Prochain écart de preuve : qualifier les logs sûrs depuis une archive candidate installée hors workspace, dans un scope explicite et avec preuve archivée ; aucune telle qualification OBS-02 n'est revendiquée ici. Validation globale finale parent réussie : 317 tests/36 fichiers à 23:06:26 (3,29 s), types et smokes core/CLI verts ; cela ne remplace pas une qualification dédiée des logs archivée. G2 reste non accepté et dépend de G1, dont les travaux en revue ne valent pas acceptation.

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

### 2026-10-07 — OBS-02 : validation finale parent réussie, qualification dédiée des logs encore attendue

- Inspection de `packages/core/services/logger/logger.ts`, `logger.adapter.ts`, `logger.factory.ts`, `http/http-error.interceptor.ts` et de leurs tests `__tests__/logger.test.ts` et `http/__tests__/http-error.interceptor.test.ts` : allowlist production, absence de chemins/secrets/textes d'erreur et préservation des erreurs/causes ; redaction structurée connue hors production, sans garantie sur les messages applicatifs arbitraires.
- Contrat public historique conservé : header trimé non vide ≤ 128, sinon générateur injecté inchangé ; réponses/Problem Details gardent l'ID public. Dans les logs, UUID reconnu → `requestId`, autre ID → `requestIdHash`, SHA-256 UTF-8 de l'ID public exact, hex minuscule. Pseudonymisation seulement, vulnérable à la devinette par dictionnaire.
- Migration des sorties/dashboards : `pathname` supprimé ; événements/catégories fixes et méthode/statut ; recherche des IDs non UUID via `requestIdHash`. Pas de query/body/headers, message/stack/cause ni code d'erreur applicatif dans les événements HTTP sûrs. Voir [contrat et limites](./contrats-framework.md#obs-02--contrat-de-la-tranche-source-en-cours).
- **Validation globale finale observée par le parent — 7 octobre 2026 :** `CI=1 bun run test` : **317 tests réussis/36 fichiers réussis**, à **23:06:26**, durée **3,29 s** ; typechecks core/CLI, `verify-package.ts`, `verify-scaffold.ts --packed-cli` et `git diff --check` réussis. **Référence globale courante.** Cette mise à jour docs-only ne rejoue pas cette suite, n'ajoute ni preuve d'archive OBS-02 ni commit de qualification. Pas d'acceptation complète OBS-02, G2 ou production. LIFE-02 et LIFE-03 restent acceptés sur leurs périmètres étroits existants.
- Prochain écart : logs sûrs sur archive candidate installée hors workspace, scénario/configuration/artefact et sortie expurgée à archiver ; il s'agit d'une qualification à réaliser, pas d'une preuve existante.

### 2026-10-07 — LIFE-02 : décision de clôture sur périmètre étroit

L'audit de clôture communiqué ne relève **aucun écart requis** sur les critères exacts : readiness false pendant startup/drain, **503** en panne, récupération et probes/attentes bornées. Recommandation retenue : **LIFE-02 accepté sur ce périmètre étroit**. Référence globale antérieure rapportée par le parent : **295 tests/35 fichiers**, à **22:46:47**, **3,37 s**, types et smokes core/CLI réussis ; aucune réexécution de ces validations par cette décision documentaire.

Vérification documentaire en lecture seule : le JSON packed r2 contient **54 assertions** ; SHA-256 du consommateur courant `readiness-consumer.ts.txt` identique au hash archivé : `604f7c1fdb2772230463972c1310270c945edeb66bfe34e8c3fa8ac44c347086`. Ce contrôle ne rejoue pas les assertions. L'archive temporaire et le lock consommateur ne sont pas conservés : leurs hashes enregistrés ne garantissent pas une reproduction identique. La preuve Redis source ne contient pas d'inventaire de hashes des sources ; aucune provenance source exacte n'est revendiquée.

Limites : admission publique possédée par l'application, omission = dépendances seulement ; aucun blocage général des routes métier ; attente appelant bornée, pas annulation driver. Archive/probes synthétiques et source/Redis réel restent séparés ; DB réelles, absence générale de fuites et déploiement non qualifiés. Le caveat historique du volume anonyme reste inchangé dans [Production](./production.md#life-02--preuves-r2-et-reproduction). LIFE-03 conserve son acceptation étroite. **G2/production non acceptés ; G2 dépend toujours de G1, encore en revue pour ses travaux engagés.** Suite : OBS-02, tokens/cookies/PII et corrélation erreur/request ID sans body sensible. Les entrées « en cours/non accepté » ci-dessous sont historiques et conservées.

### 2026-10-07 — LIFE-02 : validation globale finale parent après r2

`CI=1 bun run test` : **295 tests réussis/35 fichiers réussis**, observés par le parent à **22:46:47**, durée **3,37 s**. Typechecks core/CLI, `verify-package.ts`, `verify-scaffold.ts --packed-cli` et `git diff --check` rapportés réussis. Référence historique de validation finale LIFE-02 (295/35) ; **288/34** à 22:14:51 (3,31 s) reste la baseline historique source et les **7 tests du helper cleanup** une preuve ciblée distincte. Aucune nouvelle exécution par cette mise à jour documentaire. **LIFE-02 reste en cours/non accepté : seul l'audit de clôture reste attendu**, sans acceptation G2/production.

### 2026-10-07 — LIFE-02 : preuves r2 acquises, audit de clôture attendu

- [Archive publique r2](./evidence/life-02-packed-readiness-2026-10-07-r2.json) : **54 assertions réussies**, installation isolée/frozen et types consommateur ; vrai HTTP Bun **1.4.2/macOS arm64**, probes **synthétiques**, admission possédée explicitement par l'application, startup/retrait/drain, 503/récupération et bornes ciblées du travail raw. Ne qualifie pas la composition automatique interne ni l'absence générale de fuites mémoire.
- [Adaptateur source Redis réel r2](./evidence/life-02-redis-qualification-2026-10-07-r2.json) : Redis **7.4.9**, ioredis **6.0.0**, Docker **29.4.0**, image linux/arm64 épinglée, tmpfs sans volume Docker/persistance, endpoint dynamique **127.0.0.1**. Même client pendant **trois stop/start**, readiness 503/liveness 200 puis récupération 200 ; pause avec **32 requêtes concurrentes + 5 retries pour un seul PING raw** (maximum actif 1), récupération après unpause.
- Connexion nommée **1 → 0** après disconnect ; aucun nouveau reconnect pendant **1 s**, Redis arrêté. Observation étroite, pas absence exhaustive de fuites. Cleanup/suppression vérifiés sans erreur en **157 ms** ; campagne **4,6 s**. Scope : API publique source `Readiness` et vrai PING sur HTTP, pas lifecycle empaqueté ni composition interne. Détails de reproduction et caveat historique cleanup dans [Production](./production.md#life-02--preuves-r2-et-reproduction).
- **7 tests du nouveau helper cleanup réussis**, preuve ciblée distincte. **Validation globale finale parent réussie : 295 tests/35 fichiers**, le **7 octobre 2026 à 22:46:47** (**3,37 s**), types et smokes core/CLI verts ; **288 tests/34 fichiers** à 22:14:51 (3,31 s), types et smokes verts restent la baseline historique, distincte du total global courant. Aucune nouvelle exécution par cette mise à jour documentaire.
- **LIFE-02 reste en cours/non accepté, audit de clôture attendu sur les critères exacts** : faux pendant startup/drain, 503 en panne, récupération, probes bornées. Les preuves archive/synthétique et source/Redis réel sont complémentaires, pas combinées ; aucun scénario packed + Redis réel n'est ajouté comme exigence de clôture. DB réelles et déploiement non qualifiés ; LIFE-03 conserve son acceptation étroite, sans acceptation G2/production. Les entrées source ci-dessous sont historiques.

### 2026-10-07 — LIFE-02 : validation finale parent de la tranche source (historique avant r2)

`CI=1 bun run test` : **288 tests réussis/34 fichiers réussis**, observés par le parent à **22:14:51**, durée **3,31 s**. Typechecks core/CLI, `verify-package.ts`, `verify-scaffold.ts --packed-cli` et `git diff --check` rapportés réussis. Cette validation était la référence de la tranche source et reste une baseline historique ; la validation finale historique LIFE-02 après r2 est **295 tests/35 fichiers**, observés par le parent le **7 octobre 2026 à 22:46:47** (**3,37 s**), types et smokes core/CLI verts. **286/34** reste la baseline historique avant les deux nouveaux tests et **273/32** la référence historique de clôture LIFE-03. LIFE-02 reste en cours/à qualifier, LIFE-03 accepté sur son périmètre étroit ; aucune qualification readiness empaquetée, DB/cache réels ou G2/production n'est déduite des smokes réussis.

### 2026-10-07 — LIFE-02 : tranche readiness source, non acceptée (historique avant r2)

`HealthModule.isReady` optionnel contrôle l'admission avant/après les probes, hors cache. La composition interne utilise un état par application et le guard partagé `health.ready` : fermé pendant startup, ouvert après succès seulement, fermé synchroniquement par stop, sans réouverture si stop est demandé pendant startup ni pendant rollback. La factory publique `createApplicationContainer` expose `isReady` optionnel mais laisse l'état à l'application ; omission = dépendances seulement. Liveness demeure indépendante.

Une seule opération raw, un seul outcome borné et un seul timer par probe ; les retries après timeout ne multiplient ni travail driver ni subscriptions retenues. Tests unitaires présents : 100 retries séquentiels puis résolution/rejet tardif. Toute résolution, **même false**, signifie succès ; throw/rejet ou timeout signifie panne. Le timeout n'annule pas le driver et ce contrôle de subscriptions n'est pas une qualification générale de fuite mémoire.

Tests source inspectés : vrai Kernel avec admission manuelle (`readiness.integration.test.ts`) ; composition avec Bun server gated pour admission automatique (`admission-network.test.ts`), startup/drain, stop pendant startup, rollback, isolation, 503/récupération et requête en vol, liveness indépendante. Pas de dépendances DB/cache réelles ni de preuve de reconnexion/absence de fuites de connexions ; parcours readiness empaqueté non qualifié.

Baseline parent **286 tests/34 fichiers**, historique avant les deux nouveaux tests de retries ; validation finale parent **288 tests/34 fichiers réussis**, à **22:14:51** (**3,31 s**), détaillée dans l'entrée ci-dessus. Aucun test ni smoke nouvellement exécuté par cette mise à jour documentaire. LIFE-02 reste non accepté ; LIFE-03 conserve son acceptation étroite. Voir le [contrat courant](./contrats-framework.md#life-02--tranche-readiness-acceptée-sur-périmètre-étroit-2026-10-07).

### 2026-10-07 — LIFE-03 : acceptation limitée après audit indépendant

**Décision de clôture — 2026-10-07 : LIFE-03 accepté sur son périmètre étroit.** L’audit indépendant de clôture ne relève aucun écart requis sur les critères exacts : SIGTERM/SIGINT en processus enfant, requête lente et stream simultanés, dépassement de budget, nettoyage du timer helper et conservation de l’ownership jusqu’au règlement réel. Les preuves source et la qualification contrôlée empaquetée sont complémentaires. Référence globale existante rapportée par le parent : **273 tests/32 fichiers**, à **21:23:31**, durée **3,27 s**, avec types et smokes core/CLI réussis ; [JSON archivé](./evidence/life-03-packed-qualification-2026-10-07.json). Aucun test nouveau ni nouvelle exécution de ces validations n’est revendiqué par cette décision documentaire.

**Limites conservées :** Bun **1.4.2**, macOS **arm64** uniquement ; trafic contrôlé sur scaffold **module instrumenté**, pas sur template inchangé ni sur le template base. Le nettoyage du timer de `withDeadline` est directement asserté par les tests helper existants ; l’arrêt du polling Kernel est établi par inspection seulement, pas par une assertion directe équivalente. Le startup reste interne à la composition ; les budgets DI restent opt-in et ne sont pas câblés par `createApplicationContainer`. Le template ne programme aucun retry automatique. Le travail non coopératif relève d’un superviseur externe : SIGKILL/137 n’est pas un cleanup gracieux, et un timer JS ne préempte pas l’event loop. Cette acceptation ne vaut ni G2, ni qualification production, ni nouvelle campagne depuis clone propre, ni matrice Bun/plateformes.

**Prochaine qualification existante : OBS-02 — À qualifier.** Fixtures tokens/cookies/PII et corrélation erreur/request ID sans body sensible. Logs sûrs, charge/fault injection et déploiement/rollback restent des critères G2 distincts.

Les entrées antérieures et leurs décisions provisoires restent historiques ; cette décision les supplante pour le statut courant.

### 2026-10-07 — LIFE-03 : validation finale de la qualification empaquetée

**Validation finale rapportée par le parent — 7 octobre 2026 :** `CI=1 bun run test` : **273 tests réussis / 32 fichiers réussis**, observés à **21:23:31**, durée **3,27 s**. Typechecks core et CLI, `verify-package.ts`, `verify-scaffold.ts --packed-cli --evidence docs/evidence/life-03-packed-qualification-2026-10-07.json` et `git diff --check` rapportés réussis. Cette validation était la référence globale à la clôture LIFE-03 ; **263 tests/31 fichiers** reste la preuve historique de la tranche startup à 20:51:08. Aucune nouvelle qualification depuis clone propre, acceptation G2 ou qualification production n’est déduite de ces résultats.

### 2026-10-07 — LIFE-03 : preuves empaquetées et politique opérateur

- Preuve parent archivée : [`life-03-packed-qualification-2026-10-07.json`](./evidence/life-03-packed-qualification-2026-10-07.json), Bun 1.4.2/macOS arm64 ; trois scénarios sur le scaffold module généré par le binaire CLI installé depuis archive, puis instrumenté (module/routes, budget Kernel et observation des callbacks). Ce n’est plus une preuve exclusivement sur fixture source, ni un template inchangé sous trafic.
- Handler lent et stream suivi actifs simultanément : SIGTERM et SIGINT observés chacun une fois, joignant la même opération encore pending. Gracieux : HTTP 200, bodies exacts `complete` et `started\n`, cleanup unique après règlement, sortie naturelle 0. Timeout tardif : drain 100 ms, abort observé sans règlement automatique, gate IPC libérée puis retry explicite, cleanup unique et sortie naturelle 1. Non coopératif : gate retenue, ressources conservées, superviseur externe à 800 ms, SIGKILL/137 sans cleanup gracieux.
- Mesures locales : sorties à 14/121/806 ms ; escalade à 801 ms, sans garantie hard real-time. `emergencyCleanup: false` dans les trois scénarios ; escalade de politique distincte du kill de secours. Empreintes archives, scripts/fixtures, main original et sources modifiées par scénario archivées ; détails et commande de reproduction dans [Production](./production.md).
- **En cours — preuves empaquetées acquises, décision de clôture à confirmer.** Les critères étroits LIFE-03 disposent de preuves complémentaires ; timers couverts par tests ciblés historiques. Validation globale finale parent réussie : 273 tests/32 fichiers à 21:23:31 (3,27 s) ; 263/31 reste la baseline historique startup. Pas de nouvelle qualification clone propre, de clôture G2 ou de revendication production ; préserver les preuves historiques ci-dessous.

### 2026-10-07 — LIFE-03 : validation finale startup interne

**Validation finale de la tranche startup rapportée par le parent — 7 octobre 2026 :** `CI=1 bun run test` : **263 tests réussis / 31 fichiers réussis**, observés à **20:51:08**, durée **3,28 s**. Les typechecks des deux packages, le smoke archive core `verify-package.ts`, le smoke CLI empaqueté `verify-scaffold.ts --packed-cli` et `git diff --check` sont tous rapportés réussis. Cette preuve historique clôt la validation parent de la tranche startup, sans valider les changements ultérieurs de qualification empaquetée ; les **241 tests/30 fichiers** restent une preuve historique avant startup, et les **22/22 tests** une preuve ciblée distincte. Aucune nouvelle qualification depuis clone propre ni qualification production n'est revendiquée ; LIFE-03 restait alors **en cours/non accepté** (statut historique avant clôture).

### 2026-10-07 — LIFE-03 : signaux réels sous trafic simultané et prochaine tranche (historique avant budgets DI/startup)

- `packages/core/integration-tests/signal-traffic.integration.test.ts` lance la fixture `packages/core/integration-tests/fixtures/signal-traffic.ts` dans de vrais processus enfants Bun : **quatre tests**, SIGTERM et SIGINT chacun en drain gracieux et en dépassement de délai coopératif, avec handler lent et stream actifs simultanément.
- En mode gracieux, le processus et les dépendances restent vivants jusqu'à libération explicite du travail ; les deux réponses se terminent. En mode deadline (drain HTTP de 250 ms), les deux travaux coopèrent avec l'abort ; l'entrypoint observe l'erreur de drain puis retente `app.stop()` après règlement réel du travail suivi.
- Assertions : fin des deux travaux avant fermeture de la ressource de module, puis disposal DI ; événements de fin/cleanup chacun exactement une fois ; sortie naturelle de code 0 dans une attente bornée (5 s), stderr vide et réécoute HTTP sur le même port. Le SIGKILL de secours du harnais n'est pas la preuve de sortie naturelle.
- L'entrypoint possède les handlers SIGTERM/SIGINT et coalesce l'arrêt. La fixture suit le style scaffold mais utilise les sources du dépôt : **ce ne sont pas les templates générés par le CLI empaqueté exécutés sous ces signaux et ce trafic**. Les smokes empaquetés restent une preuve distincte. Aucune garantie de terminaison d'un travail non coopératif n'est démontrée.
- Validation complète rapportée comme réussie par le parent : `bun run test`, `bun run typecheck`, `verify-package.ts`, `verify-scaffold.ts --packed-cli` et `git diff --check`. Le parent a relancé `CI=1 bun run test` et observé **218 tests réussis / 28 fichiers réussis**, à 20:21:14, durée 3,21 s. Les comptes historiques ci-dessous sont conservés.
- LIFE-03 reste **en cours/non accepté** : budgets globaux startup/acquisition/DI encore ouverts. Prochaine tranche, **plan seulement, non implémenté** : budgets totaux distincts et opt-in pour startup, acquisition et cleanup DI ; conserver les opérations réelles et leur ownership jusqu'à règlement, bloquer cleanup/restart prématurés et tester les règlements/rejets tardifs. Un `Promise.race` peut borner l'attente, mais ne doit jamais simuler une annulation ni faire perdre le suivi du travail réel. Aucun commit créé.

### 2026-10-07 — LIFE-03 : validation finale des corrections

- Validation complète rapportée par l'orchestrateur : `bun run test` **214/214 tests, 27 fichiers réussis** ; `bun run typecheck`, `verify-package.ts`, `verify-scaffold.ts --packed-cli` et `git diff --check` réussis.
- Cette preuve complète les validations ciblées ci-dessous sans modifier leurs comptes historiques. Aucun commit créé ; LIFE-03 reste en cours/non accepté : signaux processus sous trafic et budgets globaux startup/acquisition/DI restent à qualifier.

### 2026-10-07 — LIFE-03 : rétention DI pendant cleanup tardif de modules

- Revue : le composite bloquait start sur `pendingCleanup`, mais un stop retry pouvait réussir après vidage de `startedResources` et la composition disposait la DI dès le rejet de modules.stop. Une fermeture tardive pouvait alors utiliser des services déjà fermés.
- Correction : `CompositeApplicationModule.hasPendingCleanup()` expose la quiescence réelle. Stop retry rejette pendant cleanup pending sans réinvoquer resource.stop. La composition conserve la DI et bloque restart en arrêt normal et rollback startup, y compris après rollback interne du composite. Après règlement, stop retry termine le cleanup/disposal exactement une fois ; le règlement seul ne débloque pas restart.
- Trois régressions gated font utiliser la DI par le cleanup après deadline : arrêt normal, échec resource.start et échec construction des handlers. Vérification de cache conservé, absence de disposal précoce, retry refusé, stop ressource non réinvoqué, disposal unique et restart avec service neuf. Le test composite couvre également la quiescence et le retry pending.
- Validation ciblée : `bun --bun vitest run packages/core/composition/__tests__ packages/core/modules/__tests__/lifecycle-deadline.test.ts packages/core/integration-tests/application-drain.integration.test.ts` : **38/38 tests, 5 fichiers réussis**. `bun run typecheck` : core et CLI réussis. Aucun nouveau total de suite complète ni smoke annoncé ; validation globale laissée à l'orchestrateur. Aucun commit créé.
- LIFE-03 reste en cours : signaux processus sous trafic et budgets globaux startup/acquisition/DI non qualifiés.

### 2026-10-07 — LIFE-03 : correction des deux blocages, preuve ciblée

- Le drain suit le body et le travail enregistré via `trackResponseWork(response, promise)` **avant retour de la réponse**. La promesse doit couvrir toute la production ; une tâche suivie non coopérative reste pending jusqu'à son règlement réel.
- Les bodies non suivis actifs au timeout ou retournés à/après celui-ci placent définitivement le Kernel en quarantaine ; fermer le transport ne garantit pas la fin du producteur.
- Composition : après stop serveur échoué, modules/DI et serveur conservés sauf rapport explicitement `hasPendingWork() === false`. Méthode absente traitée comme état inconnu. Restart bloqué jusqu'à stop retry réussi, même après fin réelle du travail ; même politique en rollback startup.
- Régressions renforcées : retry stop précoce encore pending, start concurrent recevant la même erreur, conservation du cache DI, cleanup exactement une fois par cycle puis restart. Intégration avec vrai Kernel : handler tardif bodyless (204), retry avant règlement refusé sans cleanup, puis cleanup et restart réussis. Un body tardif non suivi serait volontairement mis en quarantaine et ne convient pas à ce scénario de récupération.
- Preuve ciblée : `bun --bun vitest run packages/core/composition/__tests__ packages/core/integration-tests/application-drain.integration.test.ts` : **32/32 tests, 4 fichiers réussis**. Premier passage : composition verte, fixture réseau incompatible avec la nouvelle quarantaine ; corrigée en réponse sans body puis passage vert. Aucun nouveau total global, typecheck ou smoke annoncé : validation globale laissée à l'orchestrateur.
- LIFE-03 reste en cours/non accepté : SIGTERM/SIGINT en processus enfant sous trafic et budgets globaux startup/acquisition/DI restent à qualifier. Aucun commit créé.

### 2026-10-07 — LIFE-03 : première tranche réseau et opérations tardives

- Finalisation DI-02/LIFE-01 commitée en trois unités : d2e0bce (DI), f268785 (harnais/transitions/smoke) et 48893f2 (acceptation/documentation). LIFE-03 reste non accepté.
- Kernel : signal client conservé après buffering du POST, signal combiné avec annulation de shutdown pour les handlers actifs. `KernelOptions.shutdownTimeoutMs` configure le drain HTTP (défaut 10 000 ms, entier positif) ; budget forcé existant de 1 000 ms inchangé.
- À expiration du drain, connexions forcées à fermer et signal abort envoyé ; l'erreur de deadline reste remontée. Polling tardif arrêté. Le même Kernel refuse de redémarrer tant qu'une ancienne promesse de handler reste active.
- Composite : après dépassement de deadline d'une fermeture, garde la promesse réelle du cleanup et refuse de démarrer avant sa fin. Aucune annulation fictive de cette ressource.
- Neuf tests Kernel : handler lent, stream finissant normalement, déconnexion POST, timeout/abort coopératif, handler non coopératif puis restart et quatre budgets invalides. Trois tests deadline/cleanup : timers nettoyés, opération continuant après timeout, restart refusé pendant cleanup réel. Défauts reproduits avant correction.
- `bun run test` : 195/195 tests, 25 fichiers. Types deux packages et smokes core/binaire CLI réussis sur l'arbre de travail basé sur 48893f2, Bun 1.4.2/macOS arm64. Pas de nouvelle qualification depuis clone propre de cette tranche.
- Revue indépendante : garde Kernel couvre la promesse du handler, pas le travail caché d'un producteur de stream après retour de Response. Un stream non coopératif après timeout reste à traiter ; la composition continue aussi à fermer ses dépendances après timeout Kernel, même si un ancien handler reste actif, et un nouveau Kernel contourne alors son garde. Ces deux points bloquaient l'acceptation de cette première tranche ; leur correction et la preuve ciblée sont consignées dans l'entrée ci-dessus, sans acceptation globale LIFE-03.
- Restent également : signaux SIGTERM/SIGINT en processus enfant avec requête lente/stream (les smokes existants ne couvrent que l'arrêt simple), startup/acquisition ne terminant pas, politique de budget global et coordination de la DI. Aucun badge production ni garantie d'arrêt complet sur les tests actuels.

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

## LIFE-03 — budgets DI opt-in et startup interne (accepté sur périmètre, 2026-10-07)

Cette tranche implémente `ContainerOptions` et `ContainerTimeoutError`, exportés depuis `@stele/core` et `@stele/core/DI`. `new Container({ acquisitionTimeoutMs, disposeTimeoutMs })` active des budgets distincts ; sans options, aucune deadline DI nouvelle. Les valeurs doivent être des entiers strictement positifs, au plus 2 147 483 647 ms.

- Acquisition : budget total par résolution racine publique, incluant ses dépendances, et non un budget renouvelé par dépendance. Le timeout ne tue pas la factory : travail brut, acquisitions tardives, ownership et rejets tardifs restent suivis.
- Disposal : budget total de l’attente publique, incluant acquisitions déjà engagées puis tous les disposers, et non un budget par disposer. `pendingDisposal` expose le résultat réel sans deadline, retenu après timeout même une fois réglé. Les nouvelles résolutions et inscriptions restent refusées jusqu’à finalisation par un retry explicite de `dispose()`, qui rapporte aussi les erreurs réelles de cleanup sans réinvoquer les disposers.
- Composition interne : `containerOptions` transmet ces options au container. Arrêt et rollback startup restent en quarantaine après timeout DI ; le règlement réel seul ne permet pas restart. Un retry de `application.stop()` doit finaliser la DI et rapporter son résultat réel. Les modules disposent encore de la DI pendant leur propre fermeture, avant le début du disposal DI. Un échec réel terminé est rapporté sans conserver artificiellement une quarantaine après libération de l’ownership.
- Limite de wiring : `createApplicationContainer` expose actuellement config/logger, pas ces budgets ; aucun changement de cette factory DI dans cette tranche. Le budget total startup est désormais implémenté dans la composition interne uniquement (contrat et preuve ciblée ci-dessous). Aucun timeout ne garantit la terminaison d’une opération non coopérative.

Preuve historique ciblée de l’intégration DI : 18/18 tests composition (4 scénarios gated DI + 14 concurrence), typecheck des deux packages réussis. Validation élargie : 122/122 tests composition/modules/DI, typecheck des deux packages, smoke archive installé hors workspace (types publics, identité de l’erreur, deadlines acquisition/disposal et finalisation unique) et contrôle whitespace réussis. À ce stade historique, LIFE-03 restait en cours/non accepté ; les mentions précédentes de budgets DI non implémentés sont historiques, et aucune qualification production nouvelle n’est revendiquée.

**Validation historique DI rapportée par le parent — 7 octobre 2026, avant la tranche startup :** `CI=1 bun run test` : **241 tests réussis / 30 fichiers réussis**, observés à **20:38:18**, durée **3,31 s**. Typecheck des deux packages, `verify-package.ts`, `verify-scaffold.ts --packed-cli` et `git diff --check` réussis. La régression de réouverture atomique du container est corrigée et couverte par **quatre tests de régression** (distincts des quatre scénarios gated de composition). Cette preuve historique remplaçait alors les comptes intermédiaires ; elle ne valide pas la nouvelle tranche startup ni l’arbre courant, et ne constitue aucune nouvelle qualification depuis clone propre ou production. À ce stade historique, LIFE-03 restait **en cours/non accepté** : le **budget total startup interne est implémenté, avec validation globale parent réussie (263 tests/31 fichiers) et qualification encore attendue** ; les budgets DI opt-in acquisition/disposal sont implémentés, sans annulation du travail réel.

### Budget total startup de la composition interne

`ApplicationCompositionOptions.startupTimeoutMs?: number` est désormais implémenté dans `packages/core/composition/application.composition.ts`. Option absente : aucune deadline startup nouvelle. Option présente : entier de **1 à 2 147 483 647 ms**, sinon `createApplicationComposition` lève une `RangeError` avant création du container.

- Une seule attente publique de `application.start()` est bornée, depuis le début de son opération de démarrage : acquisition des ressources, construction des handlers, création/démarrage du serveur et attente du rollback éventuel. Le budget n'est renouvelé ni par phase ni par ressource ; il ne couvre pas la résolution préalable du service `application`. Les starts concurrents partagent le même résultat. Le timer est nettoyé au règlement de l'attente publique ; un succès ou échec précoce conserve son résultat.
- L'expiration rejette avec `StartupTimeoutError`, mais **n'annule pas le travail brut**. Acquisition, démarrage serveur ou rollback déjà engagé restent suivis ; ressources et DI ne sont pas libérées sous ce travail. Le rollback réel ferme serveur, ressources puis DI selon les gardes de quiescence existantes, sans double cleanup.
- Les gardes vérifient la deadline aux frontières des étapes : aucune ressource suivante, aucun module de handlers suivant ni démarrage serveur suivant n'est admis après expiration dans cette opération. Si l'application rejoint un `modules.start()` déjà engagé ailleurs, sa garde contraint aussi cette acquisition partagée ; elle est retirée à la fin de l'opération, sans contaminer les retries futurs. Les constructions concurrentes de handlers restent indépendantes, chacune avec sa propre garde. Ce n'est pas une interdiction générale des résolutions DI nécessaires au travail déjà actif.
- Après timeout, `application.stop()` (y compris demandé pendant start) et ses retries rejettent promptement si le startup/rollback réel reste actif, plutôt que d'attendre indéfiniment ou de disposer prématurément la DI. Une fermeture de module ou DI encore pending conserve également son ownership. Les erreurs tardives de startup/rollback et cleanup restent observables lors des retries de stop ; un retry qui les rapporte échoue. Le règlement réel seul ne lève pas la quarantaine : **une finalisation explicite et réussie de `application.stop()` est requise avant restart**.
- **Périmètre interne uniquement** : `createApplicationComposition`, `ApplicationCompositionOptions` et `StartupTimeoutError` ne sont pas exportés par `packages/core/index.ts` ni par les sous-chemins du manifest ; `composition/` est absent de la liste `files` de l'archive. Ce n'est donc ni une option racine publique de `@stele/core`, ni une option de `KernelOptions`, de `createApplicationContainer` ou des templates empaquetés.

**Preuve ciblée startup — 7 octobre 2026 :** `bun --bun vitest run packages/core/composition/__tests__/startup-budget.test.ts` : **22/22 tests, 1 fichier réussi** (20:51:51). Validation des valeurs, budget cumulé, trois phases gated, succès/rejets tardifs, rollback serveur/composite, startup partagé externe, gardes handlers, timers et retries sont couverts. Cette preuve ciblée est distincte de la validation complète rapportée par le parent ci-dessous.

**Validation finale de la tranche startup rapportée par le parent — 7 octobre 2026 :** `CI=1 bun run test` : **263 tests réussis / 31 fichiers réussis**, observés à **20:51:08**, durée **3,28 s**. Les typechecks des deux packages, le smoke archive core `verify-package.ts`, le smoke CLI empaqueté `verify-scaffold.ts --packed-cli` et `git diff --check` sont tous rapportés réussis. Cette preuve historique clôt la validation parent de la tranche startup, sans valider les changements ultérieurs de qualification empaquetée ; les **241 tests/30 fichiers** restent une preuve historique avant startup, et les **22/22 tests** une preuve ciblée distincte. Aucune nouvelle qualification depuis clone propre ni qualification production n'est revendiquée ; LIFE-03 restait alors **en cours/non accepté** (statut historique avant clôture).

**Décision de clôture — 2026-10-07 : LIFE-03 accepté sur son périmètre étroit.** L’audit indépendant de clôture ne relève aucun écart requis sur les critères exacts : SIGTERM/SIGINT en processus enfant, requête lente et stream simultanés, dépassement de budget, nettoyage du timer helper et conservation de l’ownership jusqu’au règlement réel. Les preuves source et la qualification contrôlée empaquetée sont complémentaires. Référence globale existante rapportée par le parent : **273 tests/32 fichiers**, à **21:23:31**, durée **3,27 s**, avec types et smokes core/CLI réussis ; [JSON archivé](./evidence/life-03-packed-qualification-2026-10-07.json). Aucun test nouveau ni nouvelle exécution de ces validations n’est revendiqué par cette décision documentaire.

**Limites conservées :** Bun **1.4.2**, macOS **arm64** uniquement ; trafic contrôlé sur scaffold **module instrumenté**, pas sur template inchangé ni sur le template base. Le nettoyage du timer de `withDeadline` est directement asserté par les tests helper existants ; l’arrêt du polling Kernel est établi par inspection seulement, pas par une assertion directe équivalente. Le startup reste interne à la composition ; les budgets DI restent opt-in et ne sont pas câblés par `createApplicationContainer`. Le template ne programme aucun retry automatique. Le travail non coopératif relève d’un superviseur externe : SIGKILL/137 n’est pas un cleanup gracieux, et un timer JS ne préempte pas l’event loop. Cette acceptation ne vaut ni G2, ni qualification production, ni nouvelle campagne depuis clone propre, ni matrice Bun/plateformes.

**Prochaine qualification existante : OBS-02 — À qualifier.** Fixtures tokens/cookies/PII et corrélation erreur/request ID sans body sensible. Logs sûrs, charge/fault injection et déploiement/rollback restent des critères G2 distincts.
