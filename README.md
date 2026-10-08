# Stele

> A minimal, modular HTTP framework for [Bun](https://bun.sh).

**Statut au 7 octobre 2026 : gate G0 réaccepté sur a7654c7, socle 0.1.0 non qualifié production.** Installation frozen depuis clone propre, 148 tests, typecheck, archive core et binaire CLI empaqueté sont qualifiés sur Bun 1.4.2/macOS arm64. Publication registry, autres plateformes et qualification production restent à réaliser. Voir l'[évaluation de maturité et marché](./docs/evaluation-marche.md) et le [suivi](./docs/suivi.md) avant installation ou déploiement.

```
🗿 create-stele
```

## PERF-01 — R6 accepté sur périmètre étroit, 2026-10-08

**Décision courante — 2026-10-08 : PERF-01 accepté sur le seul périmètre local source + dépendance synthétique du protocole R6 gelé.** L’audit indépendant R6 ne relève aucun bug concret invalidant et recommande cette acceptation étroite ; cette décision adopte sa recommandation. **254 gates : 254 pass, 0 fail, 0 inconclusive.** Ce n’est ni une acceptation G2/production, ni une qualification packed/Redis, ni un SLO métier ; **G1 reste en revue**.

**Campagne et politique gelées :** gel du **2026-10-08T08:53:03.994Z**, une campagne de **226,113 s wall**, trois drivers frais et **six processus serveur** (initial + remplacement par trial), signaux SIGTERM/SIGINT/SIGTERM, ordre fixe sur hôte partagé. Par trial : warmup 5 s, nominal 30 s, restart-fault 10 s, restored 20 s à **400 offres/s**, puis idle 10 s ; 26 000 offres/trial, **78 000 offres conservées** au total. Ce taux d’offres n’est pas un débit de succès ni une capacité de production. R6 remplace l’admission immédiate/catch-up R5 par une **FIFO driver bornée à 64 offres en attente + 8 HTTP in-flight** ; la deadline par requête passe explicitement de **1 s en R5 à 2 s en R6**, depuis l’arrivée planifiée jusqu’au body complet, politique gelée avant campagne. Buffering et bursts changent le trafic : tous les paramètres numériques du workload ne sont donc pas inchangés. Les budgets d’acceptation latence **p95 ≤ 20 ms / p99 ≤ 50 ms** et les autres budgets restent inchangés (RSS ≤ 128 MiB, croissance idle ≤ 32 MiB, récupération ≤ 2 000 ms, succès sain = 1, drops sains = 0, raw ≤ 32, handoff ≤ 20 ms).

**Métrique primaire : arrivée planifiée → body complet de succès validé**, incluant scheduler et queue ; dispatch → body est un diagnostic séparé. Transport, body interrompu, deadline et tail-abort ne fabriquent pas de latence body ; les bodies complets en échec sont une population séparée. Les échecs attendus de restart restent dans les counts et le dénominateur, **pas dans les succès**.

| Mesure R6 | Trial 1 (SIGTERM) | Trial 2 (SIGINT) | Trial 3 (SIGTERM) |
|---|---:|---:|---:|
| Offres / succès totaux | 26 000 / 25 960 | 26 000 / 25 964 | 26 000 / 25 954 |
| Échecs restart attendus | 40 | 36 | 46 |
| Drops / deadlines expirées / échecs inattendus | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| Pire p95 sain (ms) | 4,107 | 4,038 | 4,304 |
| Pire p99 sain (ms) | 5,613 | 4,654 | 12,584 |
| Queue max / actifs max | 6 / 8 | 1 / 7 | 27 / 8 |
| Récupération soutenue depuis requête restart (ms) | 359,547 | 347,069 | 373,882 |
| Borne locale requête → ACK (ms) | 2,719 | 1,782 | 1,725 |
| RSS maximale échantillonnée (MiB) | 65,06 | 66,13 | 60,41 |
| Croissance idle, médianes génération de remplacement (MiB) | −9,03 | −5,16 | −4,66 |

Le pire p95 sain est **4,304 ms**, le pire p99 sain **12,584 ms** ; warmup/nominal/restored ont tous leurs succès validés (2 000/12 000/8 000 par trial). Les **122 échecs restart attendus (40/36/46)** ne sont pas des succès ; zéro drop/deadline expirée/échec inattendu sur les 78 000 offres, sans suppression d’offre. La récupération est ancrée conservativement à la **requête restart monotone locale**, avant l’issuance, pas au signal exact. L’ACK est émis après retour vrai de `child.kill` et borne la livraison/issuance ; il **ne prouve pas que le child a traité le signal**. Les médianes RSS comparent 20 samples baseline et 8 idle de la même génération de remplacement : observation finie, périodique, ni peak continu, ni long soak, ni preuve d’absence générale de fuite.

**Ownership et limites :** le ledger sérialisé `queueProof` conserve les 26 000 offres/trial ; fin de drain : `remaining = queued = active = 0`, conservation vraie. Les tailles finales des collections pending de controllers/tasks ne sont **pas directement sérialisées comme samples** : leur vacuité est soutenue par le ledger et les chemins de règlement/cleanup qui gardent l’ownership jusqu’au règlement réel, pas par une prétendue mesure finale de ces collections. L’expiration FIFO est vérifiée lorsqu’un slot est disponible, pas par éviction proactive ; des offres expirées peuvent occuper la queue tant que les slots sont occupés. Trois trials, six serveurs et l’ordre fixe sur hôte partagé limitent l’indépendance et l’extrapolation. La caractérisation R2 de saturation reste **complémentaire**, ni confirmation de haute charge, ni confirmation R2 invalidée par R6.

**Provenance de campagne :** freeze de **142 sources et 31 fichiers historiques protégés**, hashes au moment de la campagne. Ces hashes sont des références historiques ; les documents protégés modifiés par cette mise à jour ne correspondent plus à leurs hashes de campagne. Aucune assertion de correspondance courante de tous les documents protégés, de release propre ou d’équivalence source → packed.

**Validation logicielle finale observée par le parent — 2026-10-08 : 428 tests/48 fichiers réussis à 10:57:53, durée 3,28 s.** Typechecks core/CLI, vérifications des archives (`verify-package`), scaffold CLI empaqueté (`verify-scaffold --packed-cli`) et `git diff --check` réussis, selon la validation parent fournie. Les validations antérieures, notamment 423/47 à 10:44:28, restent historiques. Aucun test ni campagne rejoué par cette mise à jour **docs-only** ; aucun code, preuve ou commit modifié/créé.

**Historique inchangé : R5 FAIL (227 pass/2 fail), R3 et R4 inconclusive.** R6 ne rétroclasse aucun outcome ni métrique R5 et n’efface aucun drop ; les décisions et prochaines tâches ci-dessous sont celles de leurs étapes historiques, remplacées pour l’état courant par R6.

**Prochaine tâche au 2026-10-08 : OPS-01 existant**, préparer les preuves de déploiement/rollback prévues au suivi ; aucune implémentation démarrée automatiquement. G2/production restent non acceptés et G1 en revue.

**Références R6 :** [résumé JSON](docs/evidence/perf-01-local-confirmation-2026-10-08-r6.json), [preuve gzip](docs/evidence/perf-01-local-confirmation-2026-10-08-r6.json.gz), [configuration](packages/core/scripts/performance-confirmation-config-r6.json), [freeze de campagne](packages/core/scripts/performance-confirmation-config-r6.freeze.json).

## PERF-01 — confirmation locale R5 fail, non acceptée

**Décision historique R5 — 2026-10-08 : PERF-01 alors EN COURS, non accepté ; R5 fail.** Une seule campagne R5 pré-enregistrée : **225 s de fenêtres d’offres, 226,065 s wall**, trois trials SIGTERM/SIGINT/SIGTERM ; **229 gates : 227 pass, 2 fail, 0 inconclusive**. Trial 2, phase restored : **un drop `capOverflow` au cap driver 8**, 8 000 offres, 7 999 succès ; `trial-2.restored.drops` = **1 > 0** et `trial-2.restored.successFraction` = **0,999875 < 1 requis**. Ce drop reste dans le dénominateur. La cause n’est pas établie : ce résultat ne démontre pas une régression serveur.

**Nouveau protocole R5, gelé avant exécution :** premier ACK en ligne streamée émis seulement après que le véritable `child.kill` possédé par le parent retourne **true**, avant d’attendre le drain/exit et le remplacement. La causalité donne **request driver-local ≤ issuance réelle ≤ réception ACK driver-local** ; le délai local request → ACK borne donc request → issuance, sans soustraction cross-process. Borne pré-déclarée **≤ 20 ms**, gates toutes pass : **4,061 / 3,068 / 4,595 ms**. Le mapping d’horloge est **diagnostique uniquement**, sans gate d’acceptation d’horloge mappée en R5. Ce changement d’arithmétique d’acceptation concerne seulement le nouveau protocole : il ne transforme pas R4 en pass. Aucun budget numérique de performance n’est changé ou relevé.

**Historique préservé :** R3 demeure **inconclusive, 247 gates : 245 pass, 0 fail, 2 inconclusive** ; son erreur transport lancée à **35 001,114 ms** dans l’intervalle de signal **35 000,071–35 001,626 ms** n’est ni supprimée ni rétroclassée. R4 : outcomes causaux toutes pass, mais span d’issuance trial 1 **0,299584 ms > 0,25 ms** ; **253 gates : 251 pass, 0 fail, 2 inconclusive**, verdict inconclusive, pas pass. R1/R2 et leurs limites restent historiques ; aucune reclassification rétroactive.

**Observations R5 et budgets inchangés :** autres gates toutes pass, dont latence (pire p95 **3,426 ms**, pire p99 **4,995 ms**), RSS maximale échantillonnée par trial **65,28 / 65,94 / 66,78 MiB**, croissance idle **10,41 / −0,59 / 9,98 MiB**, récupération soutenue **369,991 / 330,200 / 357,338 ms**. Récupération mesurée depuis la **requête restart monotone locale au driver**, conservativement avant l’issuance, pas depuis le signal exact. Budgets de scénario : p95 ≤ 20 ms, p99 ≤ 50 ms, RSS ≤ 128 MiB, croissance idle ≤ 32 MiB, fenêtre restart 2 000 ms, succès sain = 1, drops sains = 0 ; cap driver 8, quota raw applicatif 32. Source locale, dépendance synthétique, hôte partagé et RSS périodique : pas SLO métier, long soak, absence générale de fuite, qualification packed/Redis ou équivalence source → packed. **À l’étape R5, ni PERF-01, ni G2, ni production n’étaient acceptés ; R6 remplace seulement le statut étroit PERF-01, G1 reste en revue.**

**Audit du drop et replay déterministe :** dans le générateur R5 réel, cap 8 : une opération antérieure encore pending, puis sept offres en retard admises en catch-up synchrone avant le callback de completion ; l’offre suivante rencontre le cap et est définitivement dropée. La trace conservée situe la requête 3636 à **54 090,972750 ms**, les launches 3637–3643 à **54 110,822458–54 110,913708 ms**, la completion 3636 à **54 111,350375 ms**, et le drop 3644 : gap de launch d’environ **19,85 ms (~20 ms)**. Le mécanisme d’admission est caractérisé ; **la cause runtime du gap reste inconnue** (pas de conclusion OS/GC ou régression serveur, ni preuve du moment exact de readiness du callback). Toutes les requêtes lancées en restored trial 2 réussissent, mais le dénominateur inclut le drop : **7 999/8 000**, pas 7 999/7 999. Le maximum raw serveur échantillonné est **7 < 32** ; ces snapshots ne prouvent ni occupation ni absence d’épuisement à l’instant précis du drop.

**Quatre tests de replay rapportés réussis :** [modèle isolé](./packages/core/scripts/paced-admission-replay.ts), [tests déterministes](./packages/core/scripts/paced-admission-replay.test.ts) et [notes/limites et instrumentation proposée](./packages/core/scripts/paced-admission-replay-notes.md). Ce replay modélise le noyau synchrone d’admission et l’ordre des callbacks, **n’exécute pas le driver réel**, ne reproduit pas l’event loop Bun ni les timestamps réels et ne démontre pas un bug de production. Les tests couvrent catch-up avant callback, callback drainé avant catch-up, backlog supérieur au cap sans queue/retry, cutoff fixe et priorité de fin de phase. L’analogie 8/9 + 7 991 succès explique algébriquement 7 999/8 000, sans faux benchmark de 8 000 requêtes. Aucun changement du driver gelé, de seuil ou d’acceptation par ce replay ; la calibration synthétique distincte ci-dessous ne constitue pas une nouvelle confirmation.

**Validation logicielle :** validation globale historique **observée par le parent le 2026-10-08 : 394 tests/44 fichiers réussis à 09:56:30, durée 3,24 s** ; typechecks complets core/CLI, vérifications des archives, scaffold CLI empaqueté et `git diff --check` tous réussis. **Ensuite**, après ajout du replay déterministe : **398 tests/45 fichiers réussis et typecheck rapportés par l’agent**, référence historique attribuée à l’agent ; aucune heure ni validation parent 398/45 fournie. **11 tests ciblés après calibration rapportés réussis par l’agent (historique).** **Validation parent précédente observée le 2026-10-08 : 409 tests/47 fichiers réussis à 10:32:15, durée 3,24 s**, typechecks core/CLI, archives, scaffold CLI empaqueté et `git diff --check` réussis. **Validation globale finale observée par le parent — 2026-10-08 : 423 tests/47 fichiers réussis**, référence logicielle historique après corrections d’audit v2, remplacée par 428/48 pour R6. Toutes les commandes finales test, typechecks core/CLI, `verify-package` (archive empaquetée), `verify-scaffold` (CLI empaqueté) et `git diff --check` ont réussi ; le parent a ensuite rejoué `CI=1 bun run test` : **423 tests/47 fichiers réussis à 10:44:28, durée 3,23 s**. Ce résultat remplace l’attente de validation parent et le résultat initialement rapporté par l’agent ; **409/47 reste historique**, aucune acceptation PERF. La validation parent R3 **384/42 à 09:30:54 (3,25 s)** reste historique. Ces validations logicielles historiques ne changent pas le verdict R5 fail et n’apportaient alors aucune acceptation PERF-01/G2/production ; seule la décision R6 ci-dessus accepte le périmètre étroit PERF-01. Aucun test ni campagne rejoué ici ; mise à jour docs-only, sans changement de code ou preuve ni commit.

**Calibration driver historique v1 — 2026-10-08, pas confirmation PERF :** configuration gelée avant exécution ; **trois processus driver frais**, chacun baseline puis stalls artificiels d’event loop **20 ms et 100 ms**, sur un **serveur de contrôle Bun synthétique** (timer nominal 2 ms, body 1 KiB), pas le framework. Durée réelle **45,10 s**. Les trois drivers frais partagent **un même serveur de contrôle, pas trois serveurs frais** ; ordre des phases/politiques fixe. Deux politiques concurrentes partagent chaque stall et le serveur : contrôle d’émission `frozen-r5-immediate-catchup-control` et `bounded-fifo-open-loop`, sans replay de la confirmation R5 ni preuve de capacité framework.

**Sémantique gelée de calibration :** **400 offres/s**, arrivées immuables espacées de 2,5 ms dans une fenêtre **half-open de 5 s (2 000 offres)** ; FIFO bornée à **64 offres en attente**, **8 requêtes HTTP in-flight par politique**, deadline **2 s depuis l’arrivée planifiée**, couvrant la consommation du body complet. La latence primaire **arrivée planifiée → body complet** inclut retard scheduler, queue et stall ; **dispatch → body** est distinct. La queue est un buffer driver, pas une admission framework ; le ledger complet dépasse les seules 64 entrées. Le drain fini permet les completions, pas de nouvelles offres ; 400 offres/s n’est pas un débit de succès ni une capacité obtenue.

**Résultats historiques v1 observés, par trial, inchangés après audit :** baseline sans drop pour les deux politiques ; stall 20 ms : contrôle immédiat **2 drops**, FIFO **0 drop / queue max 2** ; stall 100 ms : contrôle **34 drops**, FIFO **0 drop / queue max 34**. Sous stall 100 ms, FIFO p99 arrivée → body **58,41–61,33 ms**, contre p99 dispatch → body **2,68–2,74 ms**. Ce dépassement serait un **échec honnête du budget p99 antérieur de 50 ms sous ce stall artificiel**, pas une confirmation PERF passée ; aucun gate à 100 ms ni seuil relevé. Les drops ne figurent pas dans les distributions body : leurs counts restent indispensables. Zéro drop ne signifie pas acceptation de calibration ou de performance.

**Limites et recommandation :** CPU driver **5,21–8,01 % d’un cœur**, incluant les deux politiques et le busy loop ; contention du serveur partagé, ordre fixe, hôte/runtime locaux et seulement trois trials limitent l’indépendance et l’extrapolation des tails. RSS périodique, pas peak continu ni preuve de fuite. Recommander **FIFO bornée pour un futur freeze** si le workload doit conserver les offres dues pendant les stalls : buffering, bursts et latence changent le trafic par rapport à R5. **R5 reste FAIL inchangé**, ses métriques dispatch-based ne sont pas rétroconverties ; aucune modification du Kernel, aucun contrat public de queue livré.

**Corrections d’audit présentes dans les scripts v2, sans nouvelle campagne :** les distributions primaires `bodyMetrics.successfulBody` ne contiennent que les bodies complets avec succès validé ; les bodies complets en échec sont séparés par outcome dans `failedFullBodyByOutcome`. `bodyCompletedMs` marque la consommation complète ; `settledMs` marque le règlement de l’opération et ne fabrique pas de latence body pour transport, lecture interrompue, deadline ou tail-abort sans body complet. Un body complet mais invalide, HTTP non-200 ou hors deadline reste un échec séparé, pas un succès. Diagnostics bornés : statut HTTP, nombre d’octets (y compris partiels), flags de validation, raison d’abort et stage/nom autorisé/catégorie fixe d’exception ; ni payload, ni URL/headers, ni messages d’erreur conservés par ces diagnostics.

**Ownership et provenance :** v2 remplace les assertions d’ownership hardcodées par les counts mesurés `pendingRequestControllers`, `pendingRequestTasks`, `queuedOffers` et `activeOffers` ; les requêtes actives gardent leur ownership jusqu’au règlement réel après abort. Les anciens `pendingRequests: 0` / `timersCleared: true` de v1 ne prouvent pas à eux seuls le cleanup mesuré. L’inventaire historique des **21 hashes source** et `sourcesUnchanged` décrivent l’exécution v1 seulement : **aucune correspondance revendiquée avec les sources v2 éditées présentes**, aucune preuve de campagne v2. Résumé et raw gzip historiques conservés inchangés ; tous les requests lancés y ont l’outcome success, ce qui soutient uniquement les résultats étroits ci-dessus, pas la couverture des chemins d’échec corrigés ni une capacité framework.

**Expiration FIFO, limite conservée :** le scheduler vérifie l’expiration en queue uniquement lorsqu’un slot in-flight est disponible ; ce n’est pas une éviction proactive à la deadline. Tant que tous les slots sont occupés, les entrées expirées peuvent continuer à occuper la queue bornée et provoquer de l’overflow ultérieur. Cette occupation de capacité et la sémantique de cutoff/drain doivent être déclarées dans le futur protocole.

**Références calibration :** [résumé JSON](./docs/evidence/perf-01-driver-calibration-2026-10-08.json), [raw gzip conservé, non ouvert ici](./docs/evidence/perf-01-driver-calibration-2026-10-08.raw.json.gz), [configuration gelée](./packages/core/scripts/load-driver-calibration-config.freeze.json), [notes et limites](./packages/core/scripts/load-driver-calibration-notes.md). Lecture ciblée du résumé historique, des notes et des scripts v2 actuels ; aucun code, preuve ou commit modifié, aucun test ni campagne rejoué par cette mise à jour docs-only.

**Prochaine tâche historique après calibration (remplacée par R6 et OPS-01 ci-dessus) :** adopter la recommandation FIFO bornée uniquement dans un **nouveau protocole formellement gelé avant campagne**, puis confirmer sur la même cible framework réelle à **400 offres/s**, avec latences depuis l’arrivée planifiée jusqu’au body complet contre les budgets inchangés **p95 ≤ 20 ms / p99 ≤ 50 ms** ; dispatch → body reste un diagnostic séparé. Pré-enregistrer les phases, les populations de métriques successful-body/échecs et leurs counts, les règles d’ownership et d’expiration FIFO, ainsi que les gates de ressources driver **queue ≤ 64 / in-flight ≤ 8**, la deadline et les outcomes/conservation, sans suppression d’offre, changement de dénominateur, relèvement de seuil ni relances jusqu’à pass. **À cette étape historique, la confirmation future n’avait pas été exécutée et son protocole restait à geler ; R6 est depuis exécuté et accepté sur son périmètre étroit ci-dessus.** Aucun changement de R5 ni implémentation dans le Kernel ; R5 reste fail, PERF-01 non accepté, puis OPS-01, sans acceptation G2/production.

**Références R5 :** [résumé JSON](./docs/evidence/perf-01-local-confirmation-2026-10-08-r5.json), [preuve gzip (.json.gz)](./docs/evidence/perf-01-local-confirmation-2026-10-08-r5.json.gz), [configuration](./packages/core/scripts/performance-confirmation-config-r5.json), [freeze](./packages/core/scripts/performance-confirmation-config-r5.freeze.json). Gel : **2026-10-08T07:49:19.832Z**.

**Références R4 :** [résumé JSON](./docs/evidence/perf-01-local-confirmation-2026-10-08-r4.json), [preuve gzip (.json.gz)](./docs/evidence/perf-01-local-confirmation-2026-10-08-r4.json.gz), [configuration](./packages/core/scripts/performance-confirmation-config-r4.json), [freeze](./packages/core/scripts/performance-confirmation-config-r4.freeze.json).

## PERF-01 — confirmation locale R3 inconclusive, non acceptée

**Décision — 2026-10-08 : PERF-01 EN COURS, non accepté ; R3 inconclusive, aucune confirmation pass.** Une seule exécution du protocole gelé, **225,825 s**, trois trials SIGTERM/SIGINT/SIGTERM : **247 gates, 245 pass, 0 fail, 2 inconclusive**. Trials 1 et 3 pass ; trial 2 conserve une erreur transport dont le lancement à **35 001,114 ms** tombe dans l’intervalle du signal réel **35 000,071–35 001,626 ms**. Elle n’est ni classée attendue ni discardée : les gates `trial-2.restart-fault.unexpected` et `trial-2.clock.ambiguousOutcomes` restent inconclusive. Seuils jamais ajustés après résultats ; aucune nouvelle campagne par cette mise à jour.

**Audit indépendant de l’horloge communiqué :** aucun bug concret vérifié ; verdict confirmé **245 pass, 0 fail, 2 inconclusive, pas pass**. Le lancement transport à **35 001,114 ms** est à l’intérieur de l’intervalle du signal **35 000,071–35 001,626 ms** : l’ordre lancement/signal reste ambigu, donc l’erreur n’est pas classée attendue ni supprimée.

**Historique distinct :** confirmation R1 : 174 gates pass, mais gel d’environnement incomplet et chemins d’échec d’ownership insuffisamment couverts. Confirmation R2 : cinq fail et quatre inconclusive avec soustraction invalide de `hrtime` entre processus aux origines différentes ; **pas une régression serveur démontrée**, ni preuve corroborante d’acceptation. Caractérisation R2 et confirmations R1/R2 restent immuables ; ne pas les reclasser rétroactivement.

**R3 corrige le protocole d’horloge :** bracket epoch autour du `child.kill` réel par le parent, mapping vers la calibration driver immuable établie avant trafic, sans soustraction cross-process `hrtime`, refit ni ajustement d’offset (**0 ajustement**). Validité et incertitude conditionnent les gates ; incertitude maximale **0,780 ms ≤ 2 ms**. L’ancre de récupération est la requête de restart monotone locale au driver, conservativement antérieure au signal réel et distincte de celui-ci. Récupérations **352 / 325 / 345 ms** depuis cette ancre jusqu’à une fenêtre soutenue de 250 ms, pas des durées exactes depuis le signal.

**Observations locales :** pire p95 **3,366 ms**, pire p99 **4,261 ms**, RSS serveur échantillonnée maximale **65,61 MiB**, croissance idle maximale **9,88 MiB**. Kernel/router/HealthModule source, dépendance synthétique 2 ms, 400 offres/s, quota applicatif raw 32 (pas défaut framework), cap client 8, logging Pino sûr parsé/compté/discardé (pas collector). Seuils gelés p95 ≤ 20 ms, p99 ≤ 50 ms, RSS ≤ 128 MiB, croissance idle ≤ 32 MiB, fenêtre restart 2 000 ms et incertitude ≤ 2 ms : budgets de ce scénario, pas SLO métier. Les **9 enfants directs possédés par le parent sont reaped**. Hôte local partagé, ordre fixe, RSS périodique : pas long soak, absence de fuite, qualification packed/Redis, équivalence source → packed ou acceptation G2/production ; G1 reste en revue.

**Validation logicielle et provenance :** 366 tests/39 fichiers est la référence historique précédente ; **Validation globale finale observée par le parent — 2026-10-08 :** `CI=1 bun run test` : **384 tests réussis/42 fichiers réussis**, à **09:30:54**, durée **3,25 s** ; typechecks core/CLI, `verify-package.ts`, `verify-scaffold.ts --packed-cli` et `git diff --check` tous réussis. **384/42 est la référence historique de validation parent R3**, remplaçant le résultat initialement rapporté par l’agent et l’attente de validation parent. Cette validation logicielle ne transforme pas R3 en confirmation pass et n’accepte ni PERF-01 ni G2/production. Inventaire R3 avant/après conservé ; le contrôle documentaire des fichiers inventoriés retrouve leurs hashes courants, sans étendre cette correspondance à tout le dépôt, à une release propre ou aux hashes historiques de tests R2 après correction d’imports. Aucun rejeu de tests ni de campagne ici.

**Prochaine tâche historique après R3 (remplacée par la tâche R5 ci-dessus) :** réduire l’ambiguïté temporelle par un ordre causal entre lancement et signal sous le même owner, ou pré-déclarer explicitement le traitement inconclusive des frontières dans un **nouveau protocole gelé avant exécution**. Ne pas rétroclasser R3, relâcher les seuils ni relancer opportunément pour obtenir pass ; ensuite seulement poursuivre PERF-01, puis OPS-01.

**Références R3 :** [résumé JSON](./docs/evidence/perf-01-local-confirmation-2026-10-08-r3.json), [preuve JSON gzip séparée](./docs/evidence/perf-01-local-confirmation-2026-10-08-r3.raw.json.gz), [configuration](./packages/core/scripts/performance-confirmation-config-r3.json) et [freeze](./packages/core/scripts/performance-confirmation-config-r3.freeze.json), gelée le 2026-10-08 à 07:25:42.913Z. Config SHA-256 `21cccdb71120fe61be7a5fc505a8dd0e155bb25e421d8cd23e5f1ae796b70240` ; freeze SHA-256 `2b41e614225bc612db329e588400933f0416ae1fcf488c6d677f6f1eb33134fa`. Lecture ciblée du résumé et du freeze uniquement, **sans ouvrir le raw gzip**.

## LIFE-02 — readiness acceptée sur périmètre étroit, 2026-10-07

`HealthModule` accepte `isReady?: () => boolean` : admission contrôlée avant/après les probes, hors cache ; omission = dépendances seulement. La composition interne gère automatiquement un état par application, fermé pendant startup/rollback, ouvert après succès seulement et fermé synchroniquement par stop, sans réouverture si stop est demandé pendant startup. La factory publique `createApplicationContainer(..., { isReady })` expose le même guard partagé sur `health.ready`, mais laisse l'état à l'application. Liveness reste indépendante ; ce guard n'interdit pas toutes les routes métier.

Chaque probe raw conserve une seule opération, un seul outcome borné et un seul timer : les retries après timeout ne multiplient ni travail driver ni subscriptions retenues. Le timeout borne l'attente, pas le driver. **Toute résolution, même false, est volontairement un succès ; throw/rejet ou timeout signifie panne.** Tests source présents : 100 retries séquentiels puis règlement tardif réussi/rejeté ; vrai Kernel avec admission manuelle ; composition via Bun server gated avec admission automatique, startup/drain, rollback, stop pendant startup, 503/récupération, isolation et requête en vol.

**Preuves r2 du 7 octobre 2026 :** [archive publique, 54 assertions réussies](./docs/evidence/life-02-packed-readiness-2026-10-07-r2.json), vrai HTTP Bun, probes synthétiques et admission applicative explicite (startup/drain, panne/récupération et bornes ciblées du travail raw) ; séparément, [adaptateur source avec Redis réel](./docs/evidence/life-02-redis-qualification-2026-10-07-r2.json), Redis 7.4.9/ioredis 6.0.0, trois stop/start sur le même client, pause avec 32 requêtes concurrentes et 5 retries pour un seul PING raw, récupération et connexion nommée 1 → 0 sans reconnect pendant 1 s après disconnect. Cette observation n'est pas une preuve exhaustive d'absence de fuites, ni un scénario combiné packed + Redis réel.

**Décision de clôture — 2026-10-07 : LIFE-02 accepté sur périmètre étroit.** L'audit communiqué ne relève aucun écart requis sur les critères exacts : readiness false pendant startup/drain, 503 en panne, récupération et probes/attentes bornées ; recommandation d'acceptation retenue. Les **288 tests/34 fichiers** (22:14:51, 3,31 s), types et smokes réussis sont une baseline historique ; **7 tests du nouveau helper cleanup réussis**, preuve ciblée distincte. **Validation globale finale rapportée par le parent — 7 octobre 2026 :** `CI=1 bun run test`, **295 tests réussis/35 fichiers réussis**, à **22:46:47**, durée **3,37 s** ; typechecks core/CLI, `verify-package.ts`, `verify-scaffold.ts --packed-cli` et `git diff --check` réussis. Référence historique de validation finale LIFE-02 (295/35). Aucune nouvelle exécution par cette mise à jour documentaire. DB réelles et déploiement non qualifiés ; LIFE-03 accepté sur son périmètre étroit, sans acceptation G2/production. Voir le [contrat détaillé](./docs/contrats-framework.md#life-02--tranche-readiness-acceptée-sur-périmètre-étroit-2026-10-07).

**Limites de preuve :** contrôle documentaire en lecture seule de 54 assertions et hash du consommateur identique à la preuve packed r2, sans rejeu. Archives/locks temporaires non conservés : pas de garantie de reproduction identique. Inventaire de hashes des sources Redis absent : pas de provenance source exacte revendiquée. Caveat historique du volume anonyme conservé dans [Production](./docs/production.md#life-02--preuves-r2-et-reproduction). **Suite courante : PERF-01, puis OPS-01 ; OBS-02 accepté sur périmètre étroit.** G2/production non acceptés ; G2 dépend toujours de G1, encore en revue pour ses travaux engagés.

## OBS-02 — logs sûrs acceptés sur périmètre étroit, 2026-10-07

Le logger Pino créé par `createLogger` en production applique une allowlist qui supprime les champs inconnus. Les événements HTTP sûrs utilisent des événements/catégories fixes et méthode/statut, sans chemin brut/query/body/headers, message/stack/cause ni code d'erreur applicatif. En développement, seuls les champs structurés sensibles connus sont expurgés ; les messages custom arbitraires et les loggers custom restent hors garantie.

Le contrat public `x-request-id` reste historique : trim, valeur non vide ≤ 128, sinon générateur injecté inchangé. Headers de réponse et Problem Details conservent l'ID original ; erreurs et causes sont préservées. Logs : UUID reconnu sous `requestId`, autre ID sous `requestIdHash` (SHA-256 UTF-8 de l'ID public exact, hex minuscule). Pseudonymisation, pas chiffrement : devinette par dictionnaire possible. Migrer les dashboards : `pathname` supprimé, recherche non UUID via `requestIdHash`.

**Décision de clôture — 2026-10-07 : OBS-02 accepté sur périmètre étroit après audit indépendant.** Les critères exacts (fixtures tokens/cookies/PII et corrélation erreur/request ID sans body sensible) sont couverts par les preuves source et empaquetée. Le bug de lookup hérité de `normalizeMessage` relevé par l'audit a été corrigé par une vérification des propriétés propres ; la régression logger finale rapportée compte **49 tests tous réussis**. Cette acceptation de scope ne vaut ni G2 ni production ; LIFE-02/LIFE-03 conservent leurs acceptations étroites. G2 dépend toujours de G1, dont les travaux engagés restent en revue. **Suite courante : OPS-01, après acceptation étroite PERF-01 R6 le 2026-10-08.**

**Preuve r2 archivée :** [obs-02-packed-logs-2026-10-07-r2.json](docs/evidence/obs-02-packed-logs-2026-10-07-r2.json), consommateur public installé hors workspace, Bun 1.4.2/macOS arm64 : **442 assertions logs exécutées**, avec paires `actual`/`expected` explicitement encodées, toutes réussies ; **54 requêtes HTTP**, et **54 assertions readiness distinctes**, à ne pas additionner au compte logs. **33 records JSON structurés production et 33 développement** ; le nombre de records pretty n'est **pas mesuré**. La corrélation est assertée par record JSON ; une recherche de sous-chaîne pretty n'est pas une preuve équivalente de corrélation par record.

**Historique et limites :** l'ancienne preuve `obs-02-packed-logs-2026-10-07.json` (**438 assertions**) est conservée comme historique, remplacée par r2 : des valeurs `undefined` étaient omises lors de la sérialisation de certaines paires. Le hash du consommateur logs courant correspond à r2 ; les hashes enregistrés sont valides, mais aucune provenance exacte source → archive n'est revendiquée. Archives et locks temporaires non conservés : pas de garantie de reproduction identique. La garantie production concerne `createLogger` ou l'adaptateur Pino explicite avec `safe: true`, pas les loggers custom ; chaînes arbitraires en développement hors scope. `requestIdHash` reste un digest devinable, pas une anonymisation. Aucun champ de chemin brut n'est réintroduit ; migration des dashboards conservée.

**Validation globale finale observée par le parent — 2026-10-07 :** `CI=1 bun run test` : **353 tests réussis/36 fichiers réussis**, à **23:20:32**, durée **3,32 s** ; typechecks core/CLI, `verify-package.ts` (**442 assertions logs et 54 assertions readiness distinctes**), `verify-scaffold.ts --packed-cli` et `git diff --check` tous réussis. **Référence historique OBS-02 après correction audit ; validation finale du 2026-10-07 réussie : 366 tests/39 fichiers, référence globale historique.** Les **317 tests/36 fichiers à 23:06:26 (3,29 s)**, types et smokes réussis restent une référence historique antérieure. Cette mise à jour docs-only rapporte les observations du parent, ne rejoue pas les validations et ne modifie ni code ni preuves.

## Packages

| Package | Description |
|---|---|
| [`@stele/core`](./packages/core) | Le framework HTTP |
| [`create-stele`](./packages/create-stele) | CLI scaffolder |

---

## Quick Start

Parcours du scaffolder validé localement contre une archive candidate de `@stele/core`. La publication registry n'a pas été vérifiée. Le CLI nécessite Bun, même avec npm/pnpm pour installer les dépendances.

```bash
npx create-stele my-app
# ou
bunx create-stele my-app
```

Le CLI propose :
- **Template** : `base` (serveur minimal) ou `module` (avec un module exemple)
- **Package manager** : `bun`, `npm`, `pnpm`
- **Installation automatique** des dépendances

### Ce que ça génère

```
my-app/
├── src/
│   ├── conf/routes/routes.yml       # Définition des routes
│   └── modules/
│       └── hello/
│           ├── hello.module.ts
│           └── hello.handler.ts
├── main.ts                          # Point d'entrée
├── package.json
├── tsconfig.json
├── bunfig.toml
├── .env.example
└── README.md
```

### Lancer l'app

```bash
cd my-app
bun run dev
# → Server started on 0.0.0.0:4444
```

```bash
curl http://localhost:4444/health/live
# → { "status": "ok" }

curl http://localhost:4444/hello/stele
# → { "message": "Hello, stele!" }
```

---

## Architecture de @stele/core

```
packages/core/
├── kernel.ts                    # Kernel (Bun.serve) + graceful shutdown
├── index.ts                     # Public API
├── DI/
│   ├── container.ts             # Container DI async
│   └── application-container.ts
├── router/
│   ├── definitions.ts           # Handler, Middleware, Route, RouteContext…
│   ├── router.ts                # Matching, middleware chain, specificity
│   └── routes-loader.ts         # YAML → Routes
├── modules/
│   ├── application-module.ts    # Interface ApplicationModule
│   ├── composite-application-module.ts
│   └── health-module.ts
├── resources/
│   └── lifecycle.ts             # LifecycleResource, DatabaseConnection…
├── http/
│   ├── http-error.interceptor.ts
│   └── request-resolver.ts
└── services/
    ├── config.service.ts        # Env vars typées
    ├── deadline.ts              # withDeadline(fn, ms)
    ├── metrics.ts               # Métriques Prometheus
    ├── readiness.ts             # Readiness probe
    └── logger/
        ├── logger.ts
        ├── logger.contract.ts
        ├── logger.factory.ts
        ├── logger.adapter.ts    # Pino
        └── in-memory-logger.adapter.ts
```

---

## Configuration

| Variable | Type | Défaut | Description |
|---|---|---|---|
| `HOST` | string | `0.0.0.0` | Adresse d'écoute |
| `PORT` | number | `4444` | Port HTTP |
| `METRICS_PORT` | number | `0` (désactivé) | Port Prometheus `/metrics` |
| `MAX_REQUEST_BODY_BYTES` | number | `16384` | Limite body |
| `ROUTES_FILE` | string (csv) | `src/conf/routes/routes.yml` | Fichier(s) de routes |
| `LOG_LEVEL` | string | `info` | Niveau de log |

---

## Dev (monorepo)

```bash
# Depuis la racine
bun install

# Tests unitaires, intégration et scaffolds
bun run test

# Qualification de l'archive core
bun run packages/core/scripts/verify-package.ts

# Qualification du binaire CLI empaqueté et des deux templates
bun run packages/create-stele/scripts/verify-scaffold.ts --packed-cli

# Utilisation non interactive du CLI
bun run packages/create-stele/bin/create-stele.ts my-app \
  --template base --package-manager bun --no-install
```

---

## Documentation

- [Index documentaire et distinction existant/cible](./docs/README.md)
- [Audit technique et preuves locales](./docs/audit.md)
- [Vision produit et utilisateurs prioritaires](./docs/vision-produit.md)
- [Backlog priorisé et gates de livraison](./docs/suivi.md)
- [Évaluation de maturité et adéquation au marché, avec protocole de mise à jour](./docs/evaluation-marche.md)
- [Contrats framework proposés](./docs/contrats-framework.md)
- [Qualification production](./docs/production.md)
- [Contribution et maintenance communautaire](./docs/communaute.md)

---

## License

MIT est déclaré dans les manifests et `packages/core/LICENSE` est inclus dans l'archive core. Le détenteur des droits a confirmé que Stele est du code original et autorise sa distribution sous licence MIT.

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

**Validation finale de la tranche startup rapportée par le parent — 7 octobre 2026 :** `CI=1 bun run test` : **263 tests réussis / 31 fichiers réussis**, observés à **20:51:08**, durée **3,28 s**. Les typechecks des deux packages, le smoke archive core `verify-package.ts`, le smoke CLI empaqueté `verify-scaffold.ts --packed-cli` et `git diff --check` sont tous rapportés réussis. Cette preuve historique clôt la tranche startup ; la référence finale existante est 273 tests/32 fichiers à 21:23:31 (3,27 s), avec types et smokes core/CLI rapportés réussis ; les **241 tests/30 fichiers** restent une preuve historique avant startup, et les **22/22 tests** une preuve ciblée distincte. Aucune nouvelle qualification depuis clone propre ni qualification production n'est revendiquée ; LIFE-03 restait alors **en cours/non accepté** (statut historique avant clôture).

**Décision de clôture — 2026-10-07 : LIFE-03 accepté sur son périmètre étroit.** L’audit indépendant de clôture ne relève aucun écart requis sur les critères exacts : SIGTERM/SIGINT en processus enfant, requête lente et stream simultanés, dépassement de budget, nettoyage du timer helper et conservation de l’ownership jusqu’au règlement réel. Les preuves source et la qualification contrôlée empaquetée sont complémentaires. Référence globale existante rapportée par le parent : **273 tests/32 fichiers**, à **21:23:31**, durée **3,27 s**, avec types et smokes core/CLI réussis ; [JSON archivé](./docs/evidence/life-03-packed-qualification-2026-10-07.json). Aucun test nouveau ni nouvelle exécution de ces validations n’est revendiqué par cette décision documentaire.

**Limites conservées :** Bun **1.4.2**, macOS **arm64** uniquement ; trafic contrôlé sur scaffold **module instrumenté**, pas sur template inchangé ni sur le template base. Le nettoyage du timer de `withDeadline` est directement asserté par les tests helper existants ; l’arrêt du polling Kernel est établi par inspection seulement, pas par une assertion directe équivalente. Le startup reste interne à la composition ; les budgets DI restent opt-in et ne sont pas câblés par `createApplicationContainer`. Le template ne programme aucun retry automatique. Le travail non coopératif relève d’un superviseur externe : SIGKILL/137 n’est pas un cleanup gracieux, et un timer JS ne préempte pas l’event loop. Cette acceptation ne vaut ni G2, ni qualification production, ni nouvelle campagne depuis clone propre, ni matrice Bun/plateformes.

**Suite courante : OPS-01 ; PERF-01 accepté sur le périmètre étroit R6 le 2026-10-08. OBS-02 accepté sur périmètre étroit le 2026-10-07.** Logs sûrs, charge/fault injection et déploiement/rollback restent des critères G2 distincts.
