# Documentation Stele

> **17 décembre 2026** — [Correctifs et contrôles](verification.md) · [Guide actuel](../packages/core/README.md) · [Statut des tickets](suivi.md). Les campagnes précédentes décrivent leur révision respective.

**Stele 1.0.1** est disponible sur npm. Le [site développeur](../apps/README.md) contient les guides bilingues, les exemples vérifiés en CI et les instructions pour lancer le playground en local. Le [rapport de qualification](qualification-1.0.md) distingue les vérifications reproductibles et les décisions externes encore nécessaires.

| Sujet | Guide |
|---|---|
| Premiers pas | [Français](../apps/website/src/content/docs/fr/getting-started.md) · [English](getting-started.md) |
| Développement | [API du cœur](../packages/core/README.md) · [Générateur](../packages/create-stele/README.md) |
| Interfaces web | [Guide Stele View](../apps/website/src/content/docs/fr/view.mdx) · [API du paquet](../packages/stele-view/README.md) · [Qualification locale](qualification-stele-view-1.0.md) |
| Mise à niveau | [Depuis 0.1](migration-0.2.0.md) · [Depuis 0.2](migration-1.0.md) · [Changements](../CHANGELOG.md) |
| Applications pilotes | [Installer Atelier, Vigie et Atlas](../pilots/README.md) · [Pagination et lectures JSON](atlas-1.1.0.md) · [Incidents, corrections et résultats](pilotes-1.0.0.md) · [Charge et endurance](charge-pilotes-1.0.0.md) |
| Exploitation | [Vérifications](verification.md) · [Qualification](qualification-1.0.md) · [Suivi](suivi.md) |
| Communauté | [Contribution](../CONTRIBUTING.md) · [Sécurité](../SECURITY.md) |

## Historique 0.1

Les campagnes ci-dessous concernent le code et les API de leurs révisions respectives. Le guide du cœur fait référence pour l’API 0.2.0.

## HTTP-01, HTTP-02 et TEST-02 — acceptés sur périmètre étroit, 2026-10-25

Après audit indépendant sans blocker, **HTTP-01** est accepté pour la frontière d'exception autour des handlers et middlewares avant/après résolution, avec traitement exactement une fois par défaut et headers contractuels ; les headers inconnus restent privés, le remplacement du service est supporté, mais la duplication manuelle de l'intercepteur ne l'est pas. **HTTP-02** est accepté sur sa checklist exacte, sans revendiquer l'exhaustivité des percent-encodings malformés, permutations de routes chevauchantes, provenances de réponse ou bodies 204. **TEST-02** est accepté pour le pipeline applicatif partagé, les overrides DI, le cleanup et les snippets littéraux du README empaqueté, sans parité de transport Bun.

Depuis, VAL-01 est accepté étroitement. **Validation parent finale observée le 2026-10-25 : 507 tests / 53 fichiers réussis à 23:08:22 en 3,25 s** ; les deux typechecks, `verify-package` avec exemples littéraux README HTTP + VAL et consommateur empaqueté, `verify-scaffold --packed-cli` et `git diff --check` ont tous réussi. **502/53 avant les corrections finales reste historique.** Mise à jour documentaire uniquement : aucun code, aucune preuve ni aucun commit ajoutés. **G1 reste bloqué par SEC-01, SEC-02, OBS-01 et TYPE-01 dans le [suivi](./suivi.md)** ; aucune acceptation G1, G2 ou production.

## OPS-01 — R3 accepté sur périmètre étroit, 2026-10-08

**Décision courante — 2026-10-08 : OPS-01 accepté sur le seul pilote local stateless R3 gelé.** L’audit indépendant de clôture communiqué ne relève aucun bug restant invalidant sur les critères exacts : image/exemple effectivement exécuté, probes, arrêt, smoke et rollback. Cette décision adopte l’acceptation étroite ; **OBS-02, LIFE-02/LIFE-03 et PERF-01 R6 conservent leurs acceptations et limites propres**. **G1 reste en revue ; G2 exige G1 et n’est pas accepté automatiquement, pas plus que la production.**

**Cible et provenance :** une exécution R3, consommateur indépendant de l’archive publique core, installé et typechecké puis bundlé ; Linux ARM64, **Bun 1.4.2**, base Docker épinglée, builds sans réseau. **11 artefacts retenus** (archive core, lock, bundle, manifests/configuration et snapshots exécutés), avec manifest ; images A/B retirées après campagne, **aucun tar d’image conservé**. Le bundle core retenu n’est ni une publication ni une qualification générale registry. Les freezes/hashes décrivent la campagne historique : les sept documents actualisés ne revendiquent plus une correspondance courante avec leurs hashes gelés. Aucun code, exemple, preuve, hash ou freeze édité ; aucun commit créé.

| Critère exécuté R3 | Observation et portée |
|---|---|
| Probes et smoke | A, bon B et A recréé : trois readiness management 200 consécutives, liveness et identité métier vérifiées |
| Refus de promotion | Mauvais B : live 200 / ready 503 ; refus préservant le **container A exact**. Bon B promu depuis la **même image B immuable** |
| Rollback réel | Ancien A détruit ; nouveau CID A recréé depuis la **même image A**, sans rebuild ni ancien A gardé en service ; smoke et fenêtre restored complets |
| Drain et ownership | Listener management séparé : ready 503 pendant drain métier ; fixtures held gardant les ressources vivantes et complétant avec l’ancienne identité et `resourceAlive`, puis cleanup ressources et fermeture management en dernier ; sorties naturelles **0 pour les deux drains**, sans SIGKILL |
| Trafic conservé | **100 offres / 100 outcomes / 100 completions**, **0 erreur / drop / mauvaise cible** ; fenêtres A/B/restored : **19/20/19** offres et completions |
| Récupération échantillonnée | Première completion réussie après switch : **36,52 / 10,09 ms**, pas mesure continue ni preuve de zéro outage |
| Cleanup exact | **3 178,86 ms < 25 s** ; containers/images possédés retirés par ownership exact (CID complet, nom exact, label structuré et image attendue), base conservée ; snapshots sémantiques des **69 containers préexistants** concordants |

**Limites de concurrence et mesure :** pacing nominal 20 offres/s, pas fixed-rate calibré ni test de charge. Trafic ordinaire : **`inflightBefore = 0` aux switches**, donc aucune requête ordinaire effectivement traversant le switch. Les fixtures held contrôlées démontrent ce franchissement et la rétention des ressources, **pas une concurrence générale du trafic**. Les observations de récupération ne prouvent ni disponibilité continue ni absence mathématique d’interruption entre samples. Temps issus du driver local ; completion de la commande signal Docker ≠ livraison du signal dans l’application.

**Guard indépendant des autres containers :** inspection sémantique de Config/HostConfig/Mounts/Ports/Networks et état stable, hashes **HMAC-SHA256**, clé aléatoire uniquement en mémoire et abandonnée après campagne. Cela soutient l’égalité **au sein de l’exécution**, pas une attestation de configuration recomputable indépendamment après coup. Aucun secret/configuration brut des containers étrangers archivé ni log étranger demandé.

**Historique OPS-01 immuable : R1 FAIL, R2 FAIL.** R1 n’a pas atteint rollback et a nécessité SIGKILL/137 ; R2 a terminé le scénario mais son comparator display était invalide comme guard de configuration. Les corrections et R3 ne rétroacceptent pas R2 ; aucune réécriture de ses counts ou de ses preuves. Ne pas confondre ces révisions OPS avec les campagnes PERF homonymes.

**Sécurité et données :** exemple/fixture local contrôlé, ports publiés sur loopback ; administration fixture **sans authentification**, pas une garantie de sécurité production. Stateless uniquement : ni migrations, ni restauration de données/DB, ni rollback de secrets. Un Dockerfile local exécuté est désormais présent ; **aucun manifeste Kubernetes ni CI de qualification production livré**.

**Validation logicielle finale observée par le parent, fournie pour le 2026-10-08 : 464 tests / 50 fichiers à 12:07:33, durée 3,24 s**, tous réussis ; typechecks core/CLI, `verify-package` sur archive empaquetée, `verify-scaffold --packed-cli` et `git diff --check` réussis. **428/48 à 10:57:53 (3,28 s) reste la référence historique PERF R6**, pas la validation globale finale courante. Aucun test ou campagne rejoué par cette mise à jour docs-only.

**Prochaine tâche : audit/clôture G1 existant**, notamment **HTTP-01, HTTP-02 et TEST-02 en revue**, puis **VAL-01 existant** pour le parcours validé ; aucun nouveau ticket, aucune implémentation ou acceptation G2/production automatique.

**Références OPS R3 :** [preuve JSON](evidence/ops-01-local-deployment-2026-10-08-r3.json), [freeze préalable](evidence/ops-01-local-deployment-2026-10-08-r3.freeze.json), [exemple exécuté et limites](../packages/create-stele/examples/ops-01/README.md), [artefacts retenus](../packages/create-stele/examples/ops-01/artifacts-r3), [audit documentaire post-run](../packages/create-stele/examples/ops-01/r3-audit.json).

## Parcours de lecture

| Document | Question traitée | Nature |
|---|---|---|
| [Audit](./audit.md) | Quels constats et preuves historiques ont motivé le plan ? | Diagnostic historique |
| [Évaluation maturité et marché](./evaluation-marche.md) | Le produit actuel est-il adoptable et quelles preuves manquent ? | Référence évolutive, actualisée le 25 octobre 2026 |
| [Vision produit](./vision-produit.md) | Pour qui construire Stele et pourquoi ? | Cadrage PO proposé |
| [Suivi et gates](./suivi.md) | Que livrer ensuite et comment accepter une livraison ? | Backlog priorisé |
| [Contrats framework](./contrats-framework.md) | Quelles garanties stabiliser ? | Spécification cible |
| [Production](./production.md) | Quelles preuves réunir avant de déployer ? | Qualification cible |
| [Communauté](./communaute.md) | Comment contribuer et maintenir le produit ? | Politique proposée |
| [README core](../packages/core/README.md) | Quelle structure et quelle API sont présentes ? | Présentation technique avec réserves |

## Règles documentaires

- « Présent » signifie observable dans le code ; « vérifié » exige une commande et son résultat.
- Un statut livré exige tests, exemple indépendant, documentation et revue.
- Une proposition d'API n'est pas un import utilisable. Ne pas copier un contrat cible comme exemple de production.
- Aucun pourcentage subjectif ni date de livraison inventée. L'ordre des gates détermine la séquence.
- Un seul suivi : les IDs et statuts restent dans `suivi.md`, pas dans plusieurs checklists concurrentes.
- Remplacer les liens `file:///Users/…` par des chemins relatifs utilisables après clonage.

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

**Validation logicielle historique PERF R6 observée par le parent — 2026-10-08 : 428 tests/48 fichiers réussis à 10:57:53, durée 3,28 s.** Typechecks core/CLI, vérifications des archives (`verify-package`), scaffold CLI empaqueté (`verify-scaffold --packed-cli`) et `git diff --check` réussis, selon la validation parent fournie. Les validations antérieures, notamment 423/47 à 10:44:28, restent historiques. Aucun test ni campagne rejoué par cette mise à jour **docs-only** ; aucun code, preuve ou commit modifié/créé.

**Historique inchangé : R5 FAIL (227 pass/2 fail), R3 et R4 inconclusive.** R6 ne rétroclasse aucun outcome ni métrique R5 et n’efface aucun drop ; les décisions et prochaines tâches ci-dessous sont celles de leurs étapes historiques, remplacées pour l’état courant par R6.

**Suite historique après PERF R6 : OPS-01**, depuis accepté étroitement en R3 ; **suite courante : audit G1 (HTTP-01/HTTP-02/TEST-02), puis VAL-01 existant**. G2/production non acceptés ; aucune implémentation automatique.

**Références R6 :** [résumé JSON](evidence/perf-01-local-confirmation-2026-10-08-r6.json), [preuve gzip](evidence/perf-01-local-confirmation-2026-10-08-r6.json.gz), [configuration](../packages/core/scripts/performance-confirmation-config-r6.json), [freeze de campagne](../packages/core/scripts/performance-confirmation-config-r6.freeze.json).

## PERF-01 — confirmation locale R5 fail, non acceptée

**Décision historique R5 — 2026-10-08 : PERF-01 alors EN COURS, non accepté ; R5 fail.** Une seule campagne R5 pré-enregistrée : **225 s de fenêtres d’offres, 226,065 s wall**, trois trials SIGTERM/SIGINT/SIGTERM ; **229 gates : 227 pass, 2 fail, 0 inconclusive**. Trial 2, phase restored : **un drop `capOverflow` au cap driver 8**, 8 000 offres, 7 999 succès ; `trial-2.restored.drops` = **1 > 0** et `trial-2.restored.successFraction` = **0,999875 < 1 requis**. Ce drop reste dans le dénominateur. La cause n’est pas établie : ce résultat ne démontre pas une régression serveur.

**Nouveau protocole R5, gelé avant exécution :** premier ACK en ligne streamée émis seulement après que le véritable `child.kill` possédé par le parent retourne **true**, avant d’attendre le drain/exit et le remplacement. La causalité donne **request driver-local ≤ issuance réelle ≤ réception ACK driver-local** ; le délai local request → ACK borne donc request → issuance, sans soustraction cross-process. Borne pré-déclarée **≤ 20 ms**, gates toutes pass : **4,061 / 3,068 / 4,595 ms**. Le mapping d’horloge est **diagnostique uniquement**, sans gate d’acceptation d’horloge mappée en R5. Ce changement d’arithmétique d’acceptation concerne seulement le nouveau protocole : il ne transforme pas R4 en pass. Aucun budget numérique de performance n’est changé ou relevé.

**Historique préservé :** R3 demeure **inconclusive, 247 gates : 245 pass, 0 fail, 2 inconclusive** ; son erreur transport lancée à **35 001,114 ms** dans l’intervalle de signal **35 000,071–35 001,626 ms** n’est ni supprimée ni rétroclassée. R4 : outcomes causaux toutes pass, mais span d’issuance trial 1 **0,299584 ms > 0,25 ms** ; **253 gates : 251 pass, 0 fail, 2 inconclusive**, verdict inconclusive, pas pass. R1/R2 et leurs limites restent historiques ; aucune reclassification rétroactive.

**Observations R5 et budgets inchangés :** autres gates toutes pass, dont latence (pire p95 **3,426 ms**, pire p99 **4,995 ms**), RSS maximale échantillonnée par trial **65,28 / 65,94 / 66,78 MiB**, croissance idle **10,41 / −0,59 / 9,98 MiB**, récupération soutenue **369,991 / 330,200 / 357,338 ms**. Récupération mesurée depuis la **requête restart monotone locale au driver**, conservativement avant l’issuance, pas depuis le signal exact. Budgets de scénario : p95 ≤ 20 ms, p99 ≤ 50 ms, RSS ≤ 128 MiB, croissance idle ≤ 32 MiB, fenêtre restart 2 000 ms, succès sain = 1, drops sains = 0 ; cap driver 8, quota raw applicatif 32. Source locale, dépendance synthétique, hôte partagé et RSS périodique : pas SLO métier, long soak, absence générale de fuite, qualification packed/Redis ou équivalence source → packed. **À l’étape R5, ni PERF-01, ni G2, ni production n’étaient acceptés ; R6 remplace seulement le statut étroit PERF-01, G1 reste en revue.**

**Audit du drop et replay déterministe :** dans le générateur R5 réel, cap 8 : une opération antérieure encore pending, puis sept offres en retard admises en catch-up synchrone avant le callback de completion ; l’offre suivante rencontre le cap et est définitivement dropée. La trace conservée situe la requête 3636 à **54 090,972750 ms**, les launches 3637–3643 à **54 110,822458–54 110,913708 ms**, la completion 3636 à **54 111,350375 ms**, et le drop 3644 : gap de launch d’environ **19,85 ms (~20 ms)**. Le mécanisme d’admission est caractérisé ; **la cause runtime du gap reste inconnue** (pas de conclusion OS/GC ou régression serveur, ni preuve du moment exact de readiness du callback). Toutes les requêtes lancées en restored trial 2 réussissent, mais le dénominateur inclut le drop : **7 999/8 000**, pas 7 999/7 999. Le maximum raw serveur échantillonné est **7 < 32** ; ces snapshots ne prouvent ni occupation ni absence d’épuisement à l’instant précis du drop.

**Quatre tests de replay rapportés réussis :** [modèle isolé](../packages/core/scripts/paced-admission-replay.ts), [tests déterministes](../packages/core/scripts/paced-admission-replay.test.ts) et [notes/limites et instrumentation proposée](../packages/core/scripts/paced-admission-replay-notes.md). Ce replay modélise le noyau synchrone d’admission et l’ordre des callbacks, **n’exécute pas le driver réel**, ne reproduit pas l’event loop Bun ni les timestamps réels et ne démontre pas un bug de production. Les tests couvrent catch-up avant callback, callback drainé avant catch-up, backlog supérieur au cap sans queue/retry, cutoff fixe et priorité de fin de phase. L’analogie 8/9 + 7 991 succès explique algébriquement 7 999/8 000, sans faux benchmark de 8 000 requêtes. Aucun changement du driver gelé, de seuil ou d’acceptation par ce replay ; la calibration synthétique distincte ci-dessous ne constitue pas une nouvelle confirmation.

**Validation logicielle :** validation globale historique **observée par le parent le 2026-10-08 : 394 tests/44 fichiers réussis à 09:56:30, durée 3,24 s** ; typechecks complets core/CLI, vérifications des archives, scaffold CLI empaqueté et `git diff --check` tous réussis. **Ensuite**, après ajout du replay déterministe : **398 tests/45 fichiers réussis et typecheck rapportés par l’agent**, référence historique attribuée à l’agent ; aucune heure ni validation parent 398/45 fournie. **11 tests ciblés après calibration rapportés réussis par l’agent (historique).** **Validation parent précédente observée le 2026-10-08 : 409 tests/47 fichiers réussis à 10:32:15, durée 3,24 s**, typechecks core/CLI, archives, scaffold CLI empaqueté et `git diff --check` réussis. **Validation globale finale observée par le parent — 2026-10-08 : 423 tests/47 fichiers réussis**, référence logicielle historique après corrections d’audit v2, remplacée par 428/48 pour R6. Toutes les commandes finales test, typechecks core/CLI, `verify-package` (archive empaquetée), `verify-scaffold` (CLI empaqueté) et `git diff --check` ont réussi ; le parent a ensuite rejoué `CI=1 bun run test` : **423 tests/47 fichiers réussis à 10:44:28, durée 3,23 s**. Ce résultat remplace l’attente de validation parent et le résultat initialement rapporté par l’agent ; **409/47 reste historique**, aucune acceptation PERF. La validation parent R3 **384/42 à 09:30:54 (3,25 s)** reste historique. Ces validations logicielles historiques ne changent pas le verdict R5 fail et n’apportaient alors aucune acceptation PERF-01/G2/production ; seule la décision R6 ci-dessus accepte le périmètre étroit PERF-01. Aucun test ni campagne rejoué ici ; mise à jour docs-only, sans changement de code ou preuve ni commit.

**Calibration driver historique v1 — 2026-10-08, pas confirmation PERF :** configuration gelée avant exécution ; **trois processus driver frais**, chacun baseline puis stalls artificiels d’event loop **20 ms et 100 ms**, sur un **serveur de contrôle Bun synthétique** (timer nominal 2 ms, body 1 KiB), pas le framework. Durée réelle **45,10 s**. Les trois drivers frais partagent **un même serveur de contrôle, pas trois serveurs frais** ; ordre des phases/politiques fixe. Deux politiques concurrentes partagent chaque stall et le serveur : contrôle d’émission `frozen-r5-immediate-catchup-control` et `bounded-fifo-open-loop`, sans replay de la confirmation R5 ni preuve de capacité framework.

**Sémantique gelée de calibration :** **400 offres/s**, arrivées immuables espacées de 2,5 ms dans une fenêtre **half-open de 5 s (2 000 offres)** ; FIFO bornée à **64 offres en attente**, **8 requêtes HTTP in-flight par politique**, deadline **2 s depuis l’arrivée planifiée**, couvrant la consommation du body complet. La latence primaire **arrivée planifiée → body complet** inclut retard scheduler, queue et stall ; **dispatch → body** est distinct. La queue est un buffer driver, pas une admission framework ; le ledger complet dépasse les seules 64 entrées. Le drain fini permet les completions, pas de nouvelles offres ; 400 offres/s n’est pas un débit de succès ni une capacité obtenue.

**Résultats historiques v1 observés, par trial, inchangés après audit :** baseline sans drop pour les deux politiques ; stall 20 ms : contrôle immédiat **2 drops**, FIFO **0 drop / queue max 2** ; stall 100 ms : contrôle **34 drops**, FIFO **0 drop / queue max 34**. Sous stall 100 ms, FIFO p99 arrivée → body **58,41–61,33 ms**, contre p99 dispatch → body **2,68–2,74 ms**. Ce dépassement serait un **échec honnête du budget p99 antérieur de 50 ms sous ce stall artificiel**, pas une confirmation PERF passée ; aucun gate à 100 ms ni seuil relevé. Les drops ne figurent pas dans les distributions body : leurs counts restent indispensables. Zéro drop ne signifie pas acceptation de calibration ou de performance.

**Limites et recommandation :** CPU driver **5,21–8,01 % d’un cœur**, incluant les deux politiques et le busy loop ; contention du serveur partagé, ordre fixe, hôte/runtime locaux et seulement trois trials limitent l’indépendance et l’extrapolation des tails. RSS périodique, pas peak continu ni preuve de fuite. Recommander **FIFO bornée pour un futur freeze** si le workload doit conserver les offres dues pendant les stalls : buffering, bursts et latence changent le trafic par rapport à R5. **R5 reste FAIL inchangé**, ses métriques dispatch-based ne sont pas rétroconverties ; aucune modification du Kernel, aucun contrat public de queue livré.

**Corrections d’audit présentes dans les scripts v2, sans nouvelle campagne :** les distributions primaires `bodyMetrics.successfulBody` ne contiennent que les bodies complets avec succès validé ; les bodies complets en échec sont séparés par outcome dans `failedFullBodyByOutcome`. `bodyCompletedMs` marque la consommation complète ; `settledMs` marque le règlement de l’opération et ne fabrique pas de latence body pour transport, lecture interrompue, deadline ou tail-abort sans body complet. Un body complet mais invalide, HTTP non-200 ou hors deadline reste un échec séparé, pas un succès. Diagnostics bornés : statut HTTP, nombre d’octets (y compris partiels), flags de validation, raison d’abort et stage/nom autorisé/catégorie fixe d’exception ; ni payload, ni URL/headers, ni messages d’erreur conservés par ces diagnostics.

**Ownership et provenance :** v2 remplace les assertions d’ownership hardcodées par les counts mesurés `pendingRequestControllers`, `pendingRequestTasks`, `queuedOffers` et `activeOffers` ; les requêtes actives gardent leur ownership jusqu’au règlement réel après abort. Les anciens `pendingRequests: 0` / `timersCleared: true` de v1 ne prouvent pas à eux seuls le cleanup mesuré. L’inventaire historique des **21 hashes source** et `sourcesUnchanged` décrivent l’exécution v1 seulement : **aucune correspondance revendiquée avec les sources v2 éditées présentes**, aucune preuve de campagne v2. Résumé et raw gzip historiques conservés inchangés ; tous les requests lancés y ont l’outcome success, ce qui soutient uniquement les résultats étroits ci-dessus, pas la couverture des chemins d’échec corrigés ni une capacité framework.

**Expiration FIFO, limite conservée :** le scheduler vérifie l’expiration en queue uniquement lorsqu’un slot in-flight est disponible ; ce n’est pas une éviction proactive à la deadline. Tant que tous les slots sont occupés, les entrées expirées peuvent continuer à occuper la queue bornée et provoquer de l’overflow ultérieur. Cette occupation de capacité et la sémantique de cutoff/drain doivent être déclarées dans le futur protocole.

**Références calibration :** [résumé JSON](./evidence/perf-01-driver-calibration-2026-10-08.json), [raw gzip conservé, non ouvert ici](./evidence/perf-01-driver-calibration-2026-10-08.raw.json.gz), [configuration gelée](../packages/core/scripts/load-driver-calibration-config.freeze.json), [notes et limites](../packages/core/scripts/load-driver-calibration-notes.md). Lecture ciblée du résumé historique, des notes et des scripts v2 actuels ; aucun code, preuve ou commit modifié, aucun test ni campagne rejoué par cette mise à jour docs-only.

**Prochaine tâche historique après calibration (remplacée par R6 et OPS-01 ci-dessus) :** adopter la recommandation FIFO bornée uniquement dans un **nouveau protocole formellement gelé avant campagne**, puis confirmer sur la même cible framework réelle à **400 offres/s**, avec latences depuis l’arrivée planifiée jusqu’au body complet contre les budgets inchangés **p95 ≤ 20 ms / p99 ≤ 50 ms** ; dispatch → body reste un diagnostic séparé. Pré-enregistrer les phases, les populations de métriques successful-body/échecs et leurs counts, les règles d’ownership et d’expiration FIFO, ainsi que les gates de ressources driver **queue ≤ 64 / in-flight ≤ 8**, la deadline et les outcomes/conservation, sans suppression d’offre, changement de dénominateur, relèvement de seuil ni relances jusqu’à pass. **À cette étape historique, la confirmation future n’avait pas été exécutée et son protocole restait à geler ; R6 est depuis exécuté et accepté sur son périmètre étroit ci-dessus.** Aucun changement de R5 ni implémentation dans le Kernel ; R5 reste fail, PERF-01 non accepté, puis OPS-01, sans acceptation G2/production.

**Références R5 :** [résumé JSON](./evidence/perf-01-local-confirmation-2026-10-08-r5.json), [preuve gzip (.json.gz)](./evidence/perf-01-local-confirmation-2026-10-08-r5.json.gz), [configuration](../packages/core/scripts/performance-confirmation-config-r5.json), [freeze](../packages/core/scripts/performance-confirmation-config-r5.freeze.json). Gel : **2026-10-08T07:49:19.832Z**.

**Références R4 :** [résumé JSON](./evidence/perf-01-local-confirmation-2026-10-08-r4.json), [preuve gzip (.json.gz)](./evidence/perf-01-local-confirmation-2026-10-08-r4.json.gz), [configuration](../packages/core/scripts/performance-confirmation-config-r4.json), [freeze](../packages/core/scripts/performance-confirmation-config-r4.freeze.json).

## Mise à jour

À chaque changement public : corriger le guide concerné, joindre les preuves, mettre à jour le ticket du suivi et publier la migration si nécessaire. À chaque revue de maturité ou candidate de release, actualiser l'[évaluation marché](./evaluation-marche.md) selon son protocole ; conserver les résultats antérieurs dans le journal du suivi. Après régression et correction, G0 est réaccepté sur a7654c7 : clone propre et artefacts core/CLI qualifiés sur Bun 1.4.2/macOS arm64. Les résultats historiques ne remplacent pas les tableaux courants du suivi.

Vérification minimale : `bun run test`, `bun run typecheck`, puis smoke des exemples modifiés. Ces commandes ne prouvent pas seules la qualification production.
