# Production : conditions de qualification

> **Référence 1.0.0** — Consulter le [guide du cœur](../packages/core/README.md), le [suivi actuel](suivi.md) et le [rapport du 17 décembre](qualification-1.0.md). Les propositions et campagnes historiques ci-dessous restent attachées à leur révision.

> **17 décembre 2026** — [Correctifs et contrôles](verification.md) · [Guide actuel](../packages/core/README.md) · [Statut des tickets](suivi.md). Les campagnes précédentes décrivent leur révision respective.

> Checklist cible, pas certification. Au 7 octobre 2026, G0 est réaccepté sur a7654c7 (Bun 1.4.2/macOS arm64), mais aucune qualification production n'est établie. Voir les risques actuels dans l'[évaluation de maturité](./evaluation-marche.md) et le [suivi](./suivi.md), distincts de l'audit historique.

## Frontière HTTP et harnais — décision du 2026-10-25

Après audit indépendant sans blocker, **HTTP-01, HTTP-02 et TEST-02 sont acceptés sur périmètre étroit**. HTTP-01 garantit l'exception boundary avant/après middleware exactement une fois par défaut, avec headers contractuels et sans divulgation des headers inconnus ; remplacer le service est supporté, dupliquer manuellement l'intercepteur ne l'est pas. HTTP-02 satisfait sa checklist exacte, sans qualification exhaustive des percent-encodings malformés, permutations de routes chevauchantes, provenances de réponse ou bodies 204. TEST-02 satisfait le pipeline applicatif partagé, les overrides DI, le cleanup et les snippets littéraux empaquetés, sans prouver la parité transport Bun.

Depuis, VAL-01 est accepté étroitement. **Validation parent finale observée le 2026-10-25 : 507 tests / 53 fichiers réussis à 23:08:22 en 3,25 s** ; les deux typechecks, `verify-package` avec exemples littéraux README HTTP + VAL et consommateur empaqueté, `verify-scaffold --packed-cli` et `git diff --check` ont tous réussi. **502/53 avant les corrections finales reste historique.** Aucun code, preuve ou commit ajouté par cette clôture documentaire. **SEC-01, SEC-02, OBS-01 et TYPE-01 du [suivi](./suivi.md) bloquent toujours G1** ; cette décision ne qualifie ni G1, ni G2, ni la production.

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

## Responsabilités

| Framework | Application | Infrastructure |
|---|---|---|
| Pipeline HTTP, limites documentées, lifecycle, probes composables | AuthN/AuthZ, secrets, validation métier, transactions, dépendances | TLS, isolation réseau, proxy, ressources, sauvegardes, orchestration |
| Logs/mesures sûrs par défaut | Redaction métier, choix des SLO et alertes | Collecte, rétention et accès aux logs |
| Signal et drain testés | Opérations annulables ou bornées | Grace period et routage hors des instances non prêtes |

Le framework ne garantit ni disponibilité de la base, ni livraison exactement une fois, ni redémarrage sans perte d'état applicatif.

## Avant de déployer

- [x] Installer l'archive candidate dans une application propre ; aucun alias privé ni dépendance implicite.
- [ ] Épingler Bun, dépendances et lockfile ; installer avec `bun install --frozen-lockfile`.
- [ ] Passer tests unitaires, types, tests de distribution et intégrations sur les plateformes supportées.
- [x] Vérifier chaque export documenté et les deux templates du CLI.
- [ ] Publier limites connues, migration et versions validées.
- [x] Confirmer la provenance du code et l'autorisation de distribution sous MIT.
- [ ] Auditer les licences des dépendances transitives avant publication registry.

Le manifest déclare actuellement Bun `>=1.0.0`. Ce n'est pas une matrice testée. Définir une version minimale depuis des preuves, puis vérifier la version stable courante à chaque release.

## Démarrage et probes

Une liveness confirme que le processus peut répondre. Une readiness décide s'il peut recevoir du trafic métier. Une réponse YAML statique 200 à `/health/ready` n'établit pas l'état des dépendances.

Les templates utilisent désormais `HealthModule` et ses handlers injectés. Sans probe applicative, readiness confirme seulement qu'aucune dépendance n'a été déclarée ; une application avec DB, cache ou service externe doit injecter ses probes et tester leurs pannes.

**LIFE-02 — accepté sur périmètre étroit, décision du 2026-10-07.** L'audit de clôture communiqué ne relève aucun écart requis sur les critères exacts : readiness false pendant startup/drain, 503 en panne, récupération et probes/attentes bornées ; recommandation d'acceptation retenue. `HealthModule.isReady` optionnel contrôle l'admission avant/après l'attente des probes, hors cache ; omission = dépendances seulement. La composition interne applique automatiquement le guard partagé `health.ready` avec un état par application : fermé pendant startup/rollback, ouvert après succès seulement, fermé synchroniquement par stop, sans réouverture si stop est demandé pendant startup. La factory publique `createApplicationContainer(..., { isReady })` expose ce guard mais l'application doit piloter l'état ; le Kernel seul ne le fait pas. Le guard ne bloque pas toutes les routes métier. Liveness reste indépendante.

Les probes sont parallèles (budget/cache par défaut 750/250 ms). Une opération raw conserve un seul outcome borné et un seul timer ; les retries après timeout ne créent ni travail driver ni subscriptions supplémentaires sur l'opération pendante. Cela borne l'attente, sans annuler le driver ni qualifier ses fuites. **Toute résolution, même false, est volontairement un succès ; signaler une panne par throw/rejet.** Timeout = échec ; règlement tardif et expiration du cache permettent la récupération.

Tests source inspectés : vrai Kernel sur sockets avec admission manuelle ; composition via serveur Bun gated avec état automatique, startup/drain, rollback, stop pendant startup, 503/récupération, isolation et requête en vol ; tests de 100 retries séquentiels après timeout puis règlement tardif réussi/rejeté. **Validation globale finale rapportée par le parent — 7 octobre 2026 :** `CI=1 bun run test` : **295 tests réussis/35 fichiers réussis**, à **22:46:47**, durée **3,37 s** ; typechecks core/CLI, `verify-package.ts`, `verify-scaffold.ts --packed-cli` et `git diff --check` réussis. Référence historique de validation finale LIFE-02 (295/35) ; **288 tests/34 fichiers** à **22:14:51** (**3,31 s**), types et smokes verts restent la baseline historique avant les qualifications r2 ; **286/34** reste la baseline avant les deux tests de retries. **7 tests du nouveau helper cleanup réussis**, preuve ciblée distincte. Aucune nouvelle exécution par cette mise à jour documentaire. Les preuves complémentaires r2 ci-dessous qualifient l'archive avec probes synthétiques et l'adaptateur source avec Redis réel, pas leur combinaison. DB réelles et déploiement restent non qualifiés ; les cases ci-dessous restent une checklist du déploiement cible, pas une négation de ces preuves locales. LIFE-03 conserve son acceptation étroite, sans acceptation G2/production.

- [ ] Échec de configuration : sortie non nulle et diagnostic sûr avant écoute.
- [ ] Échec d'acquisition : rollback des ressources déjà démarrées.
- [ ] Dépendance indisponible : readiness 503, processus encore diagnostiquable.
- [ ] Retour de la dépendance : récupération testée sans fuite de connexions.

### LIFE-02 — preuves r2 et reproduction

- [Archive publique](./evidence/life-02-packed-readiness-2026-10-07-r2.json) : **54 assertions réussies**, Bun **1.4.2/macOS arm64**, installation indépendante/frozen, types consommateur et vrai HTTP loopback. Probes **synthétiques**, admission explicitement pilotée par l'application : startup/retrait/drain, panne 503/récupération, liveness indépendante, concurrence et bornes ciblées du travail raw. Pas de composition interne automatique distribuée, d'annulation du driver ni de preuve générale d'absence de fuite mémoire.
- [Adaptateur source Redis réel](./evidence/life-02-redis-qualification-2026-10-07-r2.json) : API publique source `Readiness`, ioredis **6.0.0**, Redis **7.4.9**, Docker **29.4.0** ; image linux/arm64 épinglée `sha256:6ab0b6e7381779332f97b8ca76193e45b0756f38d4c0dcda72dbb3c32061ab99`, déjà présente (`--pull=never`). Endpoint dynamique **127.0.0.1**, `/data` en **tmpfs**, persistance désactivée et **zéro volume Docker**. Trois stop/start sur le même client : readiness 503, liveness 200 puis récupération 200, une connexion nommée. Redis paused : **32 requêtes concurrentes + 5 retries**, **un seul PING raw**, maximum actif 1, latence HTTP maximale observée **152 ms** pour budget probe **150 ms** (pas une garantie hard real-time). Unpause : récupération 200 avec même client et une connexion.
- Disconnect : connexion nommée **1 → 0**, statut `end`, compteur reconnect inchangé **12 → 12** pendant **1 000 ms**, Redis arrêté pendant l'observation. C'est une vérification étroite de connexion/reconnect, **pas une preuve exhaustive d'absence de fuites**. Cleanup : client déconnecté, serveur arrêté, conteneur supprimé et suppression vérifiée, aucune erreur ; **157 ms**, total **4 600 ms**. Le helper dispose d'un budget cleanup global indépendant **25 s**, de phases bornées et de contrôles d'ownership exacts ; ses **7 tests réussis** sont une validation ciblée, pas un compte global.

**Limites de provenance et reproduction :** vérification documentaire en lecture seule de **54 assertions** et du hash du consommateur courant, identique au hash packed r2 archivé ; aucun rejeu des assertions. L'archive temporaire et le lock consommateur ne sont pas conservés : les hashes enregistrés ne permettent pas d'affirmer une reproduction identique. Le JSON Redis ne contient pas d'inventaire des hashes des sources : aucune provenance source exacte n'est revendiquée. Suite courante : **audit G1** ; OPS-01 accepté étroitement R3, après acceptation étroite PERF-01 R6 le 2026-10-08 ; OBS-02 accepté sur périmètre étroit. **G2 reste non accepté et dépend de G1, encore en revue pour ses travaux engagés.**

Commandes depuis la racine, avec **nouveaux noms de fichiers** (les scripts refusent d'écraser une preuve existante) :

```sh
bun run packages/core/scripts/verify-package.ts --evidence docs/evidence/life-02-packed-readiness-next.json
bun run packages/core/scripts/verify-redis-readiness.ts --run --evidence docs/evidence/life-02-redis-qualification-next.json
```

La seconde commande est opt-in et nécessite Docker et l'image locale exacte ; elle crée uniquement son conteneur identifié par nom unique/label/image/ID, le stop/start/pause puis le supprime. Aucun conteneur ou volume non identifié ne doit être supprimé. **Caveat historique :** la suppression du volume anonyme de la précédente campagne de développement n'a pas été vérifiée ; r2 n'apporte pas cette preuve et ne justifie aucune suppression d'un volume non identifié. Le tmpfs sans volume de r2 évite de créer ce résidu, sans résoudre rétroactivement ce caveat.

Ces scopes sont complémentaires, **pas une qualification combinée packed + Redis réel** ; aucun tel critère supplémentaire de clôture n'est imposé. LIFE-02 est accepté sur ces seuls critères exacts, sans élargissement de qualification. Ni DB réelle, ni déploiement/rollback, ni G2/production acceptés.

## Arrêt

Séquence cible : retirer readiness → arrêter l'admission → drainer les requêtes dans un budget → fermer les ressources en ordre inverse → fermer télémétrie et listeners.

Le délai de l'orchestrateur doit dépasser la fenêtre d'arrêt retenue pour l'application plus une marge mesurée. Les budgets drain HTTP, startup interne et DI sont distincts : ils ne fournissent pas un budget global de terminaison du processus. Ne pas additionner arbitrairement des délais par ressource sans borne globale.

- [ ] SIGTERM et SIGINT testés dans un processus enfant.
- [ ] Appels stop répétés sûrs ; un seul propriétaire des handlers de signaux.
- [ ] Requête longue et stream interrompu testés.
- [ ] Ressource dont stop échoue : les autres fermetures ont quand même lieu.
- [ ] Budget dépassé : politique de sortie documentée ; aucun succès silencieux.

Le serveur n'enregistre pas lui-même les signaux. Les deux scaffolds en possèdent l'orchestration ; le smoke nominal vérifie SIGTERM pour base et SIGINT pour module. La qualification contrôlée ci-dessous ajoute trafic simultané, signaux chevauchants et dépassement de budget au scaffold module issu du CLI empaqueté. Les cases ci-dessus restent une checklist de qualification du déploiement cible, pas une négation de cette preuve locale.

### Politique opérateur en présence de travail non coopératif

1. L'application possède les handlers SIGTERM/SIGINT et partage l'opération d'arrêt déjà pending. Retirer le trafic et borner le drain HTTP ; observer et rapporter toute erreur, sans convertir un timeout en succès.
2. Tant que le handler, le producteur suivi ou le cleanup réel reste actif, conserver ses ressources et son ownership. Fermer le transport ou recevoir un abort ne prouve pas leur règlement. Ne pas disposer les dépendances sous ce travail ni redémarrer le même propriétaire prématurément.
3. Si le travail finit réellement, l'application peut retenter explicitement `shutdown()` pour finaliser le nettoyage. Ce retry est piloté par la fixture dans la preuve ci-dessous : **le template ne le programme pas automatiquement**. L'erreur initiale conserve une sortie non nulle.
4. Si le travail ne finit pas, un **superviseur externe** applique une échéance de grace period fixe à partir du premier signal, puis force la terminaison (SIGKILL dans cette qualification). Cette décision sacrifie les réponses en cours et le cleanup applicatif ; prévoir récupération métier, idempotence et diagnostic après redémarrage. Ce n'est pas un arrêt gracieux.

`process.exitCode = 1` choisit le code d'une future sortie naturelle ; il **ne termine pas les handles vivants**. Le template ne force pas automatiquement la sortie. La rétention conservatrice protège les ressources contre un cleanup prématuré, mais peut donc laisser le processus vivant jusqu'à intervention externe. Un blocage synchrone de l'event loop empêche les timers JavaScript et callbacks de progresser : sa terminaison relève également du superviseur, hors de la garantie des deadlines JS. Le scénario ci-dessous ne teste pas un blocage de l'event loop.

### Qualification contrôlée CLI empaqueté — 7 octobre 2026

**Validation finale rapportée par le parent — 7 octobre 2026 :** `CI=1 bun run test` : **273 tests réussis / 32 fichiers réussis**, observés à **21:23:31**, durée **3,27 s**. Typechecks core et CLI, `verify-package.ts`, `verify-scaffold.ts --packed-cli --evidence docs/evidence/life-03-packed-qualification-2026-10-07.json` et `git diff --check` rapportés réussis. Cette validation était la référence globale à la clôture LIFE-03 ; **263 tests/31 fichiers** reste la preuve historique de la tranche startup à 20:51:08. Aucune nouvelle qualification depuis clone propre, acceptation G2 ou qualification production n’est déduite de ces résultats.

Preuve parent : [`life-03-packed-qualification-2026-10-07.json`](./evidence/life-03-packed-qualification-2026-10-07.json), Bun **1.4.2**, macOS **arm64**. `verify-scaffold.ts --packed-cli` installe les archives core/CLI hors workspace, génère les deux templates avec le binaire installé, puis `qualify-traffic.ts` exerce le template **module**. La fixture remplace le module hello, ajoute deux routes, injecte le budget Kernel et instrumente les callbacks du `main.ts` généré sans remplacer sa logique `shutdown()` ni sa gestion d'erreur/exitCode. Un wrapper IPC contrôle libération, retry et déconnexion ; une ressource possède un handle vivant.

Dans les **trois** scénarios, handler lent et stream avec producteur enregistré via `trackResponseWork` sont actifs ensemble. Les callbacks **SIGTERM et SIGINT** sont chacun observés une fois, rejoignant **la même opération encore pending** avant tout règlement ou cleanup.

| Scénario | Budget et observations | Sortie |
|---|---|---|
| `graceful` | Drain 1 000 ms ; libération IPC après observation des deux callbacks ; règlement des deux travaux avant fermeture unique de la ressource ; HTTP **200**, bodies exacts `complete` et `started\n`, sans erreur | Naturelle **0**, 14 ms signal→sortie |
| `late-settlement-timeout` | Drain 100 ms ; abort observé pour les deux travaux, sans règlement automatique ; ressources retenues ; libération de la gate IPC, règlement réel puis retry explicite et fermeture unique | Naturelle **1**, 121 ms ; connexions interrompues, pas de succès HTTP revendiqué |
| `noncooperative` | Drain 100 ms ; abort observé mais gate jamais libérée ; handle encore vivant à l'échéance externe de **800 ms** ; aucun règlement ni `resource:stop` | Escalade **SIGKILL**, code **137**, non naturelle ; 806 ms signal→sortie |

Les timestamps archivés montrent l'escalade à 801 ms pour une échéance configurée de 800 ms, puis la sortie à 806 ms. Cette latence d'ordonnancement est une mesure locale, **pas une garantie hard real-time**, ni une valeur de production recommandée. L'attente d'observation du harnais est de 5 000 ms, distincte des budgets de drain et de supervision. Le port est réutilisable après chaque sortie ; cela ne prouve pas le cleanup gracieux après SIGKILL. `policyEscalation` est distinct de `emergencyCleanup`, resté **false** dans les trois scénarios : le kill de secours sur échec du harnais n'est jamais une preuve de succès.

### Reproductibilité et limites de cette preuve

Depuis la racine du dépôt :

```sh
bun run packages/create-stele/scripts/verify-scaffold.ts --packed-cli --evidence docs/evidence/life-03-packed-qualification-2026-10-07.json
```

Cette commande régénère le fichier indiqué : pour une nouvelle campagne, choisir un autre nom afin de préserver l'évidence historique. Le JSON archive les SHA-256 des deux archives candidates, du `main.ts` original généré, des scripts/fixtures de qualification et, par scénario, des sources effectivement modifiées (`main.ts`, wrapper, module, routes, `.env`, `tsconfig.json`). Ces empreintes identifient les entrées de la campagne ; ports et timestamps peuvent varier. Les archives temporaires sont supprimées par le script : conserver aussi les archives candidates pour une reproduction à l'identique, pas seulement leurs hashes.

Il ne s'agit ni d'une nouvelle qualification depuis clone propre, ni d'une preuve de publication registry, de tous les templates sous ce trafic, d'une matrice de plateformes ou d'un déploiement production. Les budgets et routes sont injectés par les fixtures ; les budgets startup de composition interne ne deviennent pas une API publique du scaffold. La baseline **263 tests/31 fichiers** reste historique (tranche startup à 20:51:08) ; la référence historique de clôture LIFE-03 est **273 tests/32 fichiers**, distincte de ces trois scénarios. La baseline source LIFE-02 est **288/34** ; la validation globale finale après r2 rapportée par le parent est **295 tests/35 fichiers**, le **7 octobre 2026 à 22:46:47** (**3,37 s**), types et smokes core/CLI réussis.

**Décision de clôture — 2026-10-07 : LIFE-03 accepté sur son périmètre étroit.** L’audit indépendant de clôture ne relève aucun écart requis sur les critères exacts : SIGTERM/SIGINT en processus enfant, requête lente et stream simultanés, dépassement de budget, nettoyage du timer helper et conservation de l’ownership jusqu’au règlement réel. Les preuves source et la qualification contrôlée empaquetée sont complémentaires. Référence globale existante rapportée par le parent : **273 tests/32 fichiers**, à **21:23:31**, durée **3,27 s**, avec types et smokes core/CLI réussis ; [JSON archivé](./evidence/life-03-packed-qualification-2026-10-07.json). Aucun test nouveau ni nouvelle exécution de ces validations n’est revendiqué par cette décision documentaire.

**Limites conservées :** Bun **1.4.2**, macOS **arm64** uniquement ; trafic contrôlé sur scaffold **module instrumenté**, pas sur template inchangé ni sur le template base. Le nettoyage du timer de `withDeadline` est directement asserté par les tests helper existants ; l’arrêt du polling Kernel est établi par inspection seulement, pas par une assertion directe équivalente. Le startup reste interne à la composition ; les budgets DI restent opt-in et ne sont pas câblés par `createApplicationContainer`. Le template ne programme aucun retry automatique. Le travail non coopératif relève d’un superviseur externe : SIGKILL/137 n’est pas un cleanup gracieux, et un timer JS ne préempte pas l’event loop. Cette acceptation ne vaut ni G2, ni qualification production, ni nouvelle campagne depuis clone propre, ni matrice Bun/plateformes.

**Suite courante : audit G1 ; OPS-01 accepté étroitement R3 ; PERF-01 accepté sur le périmètre étroit R6 le 2026-10-08. OBS-02 accepté sur périmètre étroit le 2026-10-07.** Logs sûrs, charge/fault injection et déploiement/rollback restent des critères G2 distincts.

## Exposition réseau et données

- Exposer l'application derrière TLS. Le serveur écoute par défaut sur `0.0.0.0`, pas uniquement localhost.
- Garder le port métriques privé et contrôler son accès si activé.
- Définir proxies de confiance avant de baser quotas ou audits sur l'IP transmise.
- Borner body, headers, temps de traitement, connexions et queues selon le cas d'usage.
- Prévoir validation, rate limiting et limites au proxy tant que les protections framework ne sont pas livrées.
- Ne pas écrire tokens, cookies, mots de passe ou données personnelles dans les logs/labels.
- Injecter les secrets à l'exécution ; ne pas copier `.env` dans une image ou une archive.

Les noms exacts de configuration disponibles se trouvent dans le code et les README. Les budgets de cette checklist ne sont pas tous configurables aujourd'hui.

## Observabilité et essais de charge

### OBS-02 — logs sûrs acceptés sur périmètre étroit, pas qualification production

`createLogger` avec `NODE_ENV=production` active l'allowlist Pino sûre : événements normalisés fixes, catégories d'erreur fixes, méthode HTTP standard, statut, port/durée numériques et corrélation validée ; champs inconnus supprimés. Les événements HTTP framework n'incluent aucun chemin brut/query/body/headers, message/stack/cause d'erreur ou code d'erreur applicatif. Les erreurs/causes originales ne sont pas modifiées. Un adaptateur Pino direct nécessite `safe: true` ; les loggers custom ne sont pas automatiquement couverts. En développement, la redaction des champs structurés connus n'expurge pas les messages custom arbitraires ou tout texte libre.

Le contrat HTTP public reste inchangé : header `x-request-id` trimé non vide ≤ 128 accepté, sinon générateur injecté inchangé (UUID par défaut). Réponse et Problem Details gardent cet ID original. Logs : UUID reconnu → `requestId` ; autre ID → `requestIdHash`, SHA-256 UTF-8 de l'ID public exact en hex minuscule. Pseudonymisation et non chiffrement : un dictionnaire d'IDs prévisibles peut retrouver leur correspondance. Ne pas traiter ce hash comme une anonymisation.

**Migration exploitation :** retirer `pathname` des dashboards/recherches de logs, utiliser les événements/catégories fixes, méthode/statut, et calculer `requestIdHash` pour rechercher un ID public non UUID. Aucun hash ne remplace les headers ou champs Problem Details publics.

**Décision de clôture — 2026-10-07 : OBS-02 accepté sur périmètre étroit après audit indépendant.** Les critères exacts (fixtures tokens/cookies/PII et corrélation erreur/request ID sans body sensible) sont couverts par les preuves source et empaquetée. Le bug de lookup hérité de `normalizeMessage` relevé par l'audit a été corrigé par une vérification des propriétés propres ; la régression logger finale rapportée compte **49 tests tous réussis**. Cette acceptation de scope ne vaut ni G2 ni production ; LIFE-02/LIFE-03 conservent leurs acceptations étroites. G2 dépend toujours de G1, dont les travaux engagés restent en revue. **Suite courante : audit G1 ; OPS-01 accepté étroitement R3, après acceptation étroite PERF-01 R6 le 2026-10-08.**

**Preuve r2 archivée :** [obs-02-packed-logs-2026-10-07-r2.json](./evidence/obs-02-packed-logs-2026-10-07-r2.json), consommateur public installé hors workspace, Bun 1.4.2/macOS arm64 : **442 assertions logs exécutées**, avec paires `actual`/`expected` explicitement encodées, toutes réussies ; **54 requêtes HTTP**, et **54 assertions readiness distinctes**, à ne pas additionner au compte logs. **33 records JSON structurés production et 33 développement** ; le nombre de records pretty n'est **pas mesuré**. La corrélation est assertée par record JSON ; une recherche de sous-chaîne pretty n'est pas une preuve équivalente de corrélation par record.

**Historique et limites :** l'ancienne preuve `obs-02-packed-logs-2026-10-07.json` (**438 assertions**) est conservée comme historique, remplacée par r2 : des valeurs `undefined` étaient omises lors de la sérialisation de certaines paires. Le hash du consommateur logs courant correspond à r2 ; les hashes enregistrés sont valides, mais aucune provenance exacte source → archive n'est revendiquée. Archives et locks temporaires non conservés : pas de garantie de reproduction identique. La garantie production concerne `createLogger` ou l'adaptateur Pino explicite avec `safe: true`, pas les loggers custom ; chaînes arbitraires en développement hors scope. `requestIdHash` reste un digest devinable, pas une anonymisation. Aucun champ de chemin brut n'est réintroduit ; migration des dashboards conservée.

**Validation globale finale observée par le parent — 2026-10-07 :** `CI=1 bun run test` : **353 tests réussis/36 fichiers réussis**, à **23:20:32**, durée **3,32 s** ; typechecks core/CLI, `verify-package.ts` (**442 assertions logs et 54 assertions readiness distinctes**), `verify-scaffold.ts --packed-cli` et `git diff --check` tous réussis. **Référence historique OBS-02 après correction audit ; validation finale du 2026-10-07 réussie : 366 tests/39 fichiers, référence globale historique.** Les **317 tests/36 fichiers à 23:06:26 (3,29 s)**, types et smokes réussis restent une référence historique antérieure. Cette mise à jour docs-only rapporte les observations du parent, ne rejoue pas les validations et ne modifie ni code ni preuves.

### PERF-01 — R6 accepté sur périmètre étroit, 2026-10-08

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

### PERF-01 — confirmation locale R5 fail, non acceptée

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

### PERF-01 — confirmation locale R3 inconclusive, non acceptée

**Décision — 2026-10-08 : PERF-01 EN COURS, non accepté ; R3 inconclusive, aucune confirmation pass.** Une seule exécution du protocole gelé, **225,825 s**, trois trials SIGTERM/SIGINT/SIGTERM : **247 gates, 245 pass, 0 fail, 2 inconclusive**. Trials 1 et 3 pass ; trial 2 conserve une erreur transport dont le lancement à **35 001,114 ms** tombe dans l’intervalle du signal réel **35 000,071–35 001,626 ms**. Elle n’est ni classée attendue ni discardée : les gates `trial-2.restart-fault.unexpected` et `trial-2.clock.ambiguousOutcomes` restent inconclusive. Seuils jamais ajustés après résultats ; aucune nouvelle campagne par cette mise à jour.

**Audit indépendant de l’horloge communiqué :** aucun bug concret vérifié ; verdict confirmé **245 pass, 0 fail, 2 inconclusive, pas pass**. Le lancement transport à **35 001,114 ms** est à l’intérieur de l’intervalle du signal **35 000,071–35 001,626 ms** : l’ordre lancement/signal reste ambigu, donc l’erreur n’est pas classée attendue ni supprimée.

**Historique distinct :** confirmation R1 : 174 gates pass, mais gel d’environnement incomplet et chemins d’échec d’ownership insuffisamment couverts. Confirmation R2 : cinq fail et quatre inconclusive avec soustraction invalide de `hrtime` entre processus aux origines différentes ; **pas une régression serveur démontrée**, ni preuve corroborante d’acceptation. Caractérisation R2 et confirmations R1/R2 restent immuables ; ne pas les reclasser rétroactivement.

**R3 corrige le protocole d’horloge :** bracket epoch autour du `child.kill` réel par le parent, mapping vers la calibration driver immuable établie avant trafic, sans soustraction cross-process `hrtime`, refit ni ajustement d’offset (**0 ajustement**). Validité et incertitude conditionnent les gates ; incertitude maximale **0,780 ms ≤ 2 ms**. L’ancre de récupération est la requête de restart monotone locale au driver, conservativement antérieure au signal réel et distincte de celui-ci. Récupérations **352 / 325 / 345 ms** depuis cette ancre jusqu’à une fenêtre soutenue de 250 ms, pas des durées exactes depuis le signal.

**Observations locales :** pire p95 **3,366 ms**, pire p99 **4,261 ms**, RSS serveur échantillonnée maximale **65,61 MiB**, croissance idle maximale **9,88 MiB**. Kernel/router/HealthModule source, dépendance synthétique 2 ms, 400 offres/s, quota applicatif raw 32 (pas défaut framework), cap client 8, logging Pino sûr parsé/compté/discardé (pas collector). Seuils gelés p95 ≤ 20 ms, p99 ≤ 50 ms, RSS ≤ 128 MiB, croissance idle ≤ 32 MiB, fenêtre restart 2 000 ms et incertitude ≤ 2 ms : budgets de ce scénario, pas SLO métier. Les **9 enfants directs possédés par le parent sont reaped**. Hôte local partagé, ordre fixe, RSS périodique : pas long soak, absence de fuite, qualification packed/Redis, équivalence source → packed ou acceptation G2/production ; G1 reste en revue.

**Validation logicielle et provenance :** 366 tests/39 fichiers est la référence historique précédente ; **Validation globale finale observée par le parent — 2026-10-08 :** `CI=1 bun run test` : **384 tests réussis/42 fichiers réussis**, à **09:30:54**, durée **3,25 s** ; typechecks core/CLI, `verify-package.ts`, `verify-scaffold.ts --packed-cli` et `git diff --check` tous réussis. **384/42 est la référence historique de validation parent R3**, remplaçant le résultat initialement rapporté par l’agent et l’attente de validation parent. Cette validation logicielle ne transforme pas R3 en confirmation pass et n’accepte ni PERF-01 ni G2/production. Inventaire R3 avant/après conservé ; le contrôle documentaire des fichiers inventoriés retrouve leurs hashes courants, sans étendre cette correspondance à tout le dépôt, à une release propre ou aux hashes historiques de tests R2 après correction d’imports. Aucun rejeu de tests ni de campagne ici.

**Prochaine tâche historique après R3 (remplacée par la tâche R5 ci-dessus) :** réduire l’ambiguïté temporelle par un ordre causal entre lancement et signal sous le même owner, ou pré-déclarer explicitement le traitement inconclusive des frontières dans un **nouveau protocole gelé avant exécution**. Ne pas rétroclasser R3, relâcher les seuils ni relancer opportunément pour obtenir pass ; ensuite seulement poursuivre PERF-01, puis OPS-01.

**Références R3 :** [résumé JSON](./evidence/perf-01-local-confirmation-2026-10-08-r3.json), [preuve JSON gzip séparée](./evidence/perf-01-local-confirmation-2026-10-08-r3.raw.json.gz), [configuration](../packages/core/scripts/performance-confirmation-config-r3.json) et [freeze](../packages/core/scripts/performance-confirmation-config-r3.freeze.json), gelée le 2026-10-08 à 07:25:42.913Z. Config SHA-256 `21cccdb71120fe61be7a5fc505a8dd0e155bb25e421d8cd23e5f1ae796b70240` ; freeze SHA-256 `2b41e614225bc612db329e588400933f0416ae1fcf488c6d677f6f1eb33134fa`. Lecture ciblée du résumé et du freeze uniquement, **sans ouvrir le raw gzip**.

**Raw R3 selon le résumé (non relu ici) :** 3 235 084 octets compressés, SHA-256 `0207beb0d959356ea9ed50e94e37629b99b17bbee23650a179b400a02041044a` ; 32 484 226 octets décompressés, SHA-256 `470df6227e4f6cf656c1451cb4cb9f96491b42202fe37909fe02757d4c8efeae`. Vérification on-disk rapportée par le résumé, pas refaite dans cette édition.

### Historique PERF-01 — caractérisation locale R2 (2026-10-07)

**Validation finale rapportée — 2026-10-07 : référence globale historique, 366 tests réussis/39 fichiers réussis.** Après correction des imports de trois nouveaux tests (`bun:test` → `vitest`, assertions inchangées), l’agent a observé `CI=1 bun run test` et les typechecks workspace core/CLI réussis ; le parent a observé `verify-package.ts`, `verify-scaffold.ts --packed-cli` et `git diff --check` réussis. Aucune heure ni durée de test n’est fournie pour cette validation. Les 353 tests/36 fichiers restent historiques OBS-02. Les hashes de ces trois fichiers de tests enregistrés pendant la campagne sont historiques après changement des imports : aucune correspondance avec leurs hashes courants n’est revendiquée. Le workload de production de la campagne est inchangé ; les preuves R2 sont conservées sans modification ni rejeu. Cette validation logicielle n’accepte pas PERF-01 : caractérisation seulement, aucun budget numérique, redémarrage sous charge différé.

**Décision — 2026-10-07 : caractérisation seulement ; aucun budget numérique d'acceptation n'existe.** Le [résumé R2](./evidence/perf-01-local-characterization-2026-10-07-r2.json) est la référence métrique de cette caractérisation historique (`perf01-summary-v3`, `perf01-metrics-v2`) : **25 phases, 108,216 s**, Bun 1.4.2, macOS arm64, Apple M5 Pro. Vrais `Kernel`, router et `HealthModule` sur les sources locales, dépendance synthétique et logging Pino sûr en production vers un sink synchrone qui parse, compte puis discard ; ni collector/disque, ni qualification packed isolée, ni équivalence source → packed. Le quota de **32 opérations raw** appartient à l'application de test, pas à un défaut framework ; cap driver **128**. Payload requête/réponse succès **1 024 octets**, limite body **2 048 octets**, délai sain **2 ms**, lent **100 ms**, budget appelant **20 ms**.

Trois répétitions **séquentielles, ordre fixe, même processus serveur**, pas trois essais indépendants/randomisés : warmup 2 s, puis nominal/saturation/coupure/lenteur/restauration/idle de 5 s chacun, après sweep de concurrence 1/8/32/128. Pas de long soak ni preuve de capacité production.

- **Nominal :** 400 requêtes offertes/s, concurrence 8, **2 000 succès validés par phase**, aucun drop ; p95 **3,25–3,35 ms**, p99 **3,58–3,76 ms**. Succès = HTTP 200 et body décodé exactement égal à `x.repeat(1024)` ; comptes et latences utilisent la même population validée, contrairement aux distributions par classe de statut.
- **Saturation :** 20 000 offertes/s, 100 000 offres par phase ; 429 du quota applicatif. Rendements succès **8 172 / 6 776,4 / 6 841,6 par seconde de fenêtre d'offre**, pas capacité framework. Drops `capOverflow` **1 370 / 8 660 / 7 514** et `overdueAtPhaseEnd` **41 / 30 / 27**, séparés : limites driver/hôte local partagé à conserver dans l'interprétation. Les rendements completed/success incluent le tail drain et divisent par la fenêtre d'offre configurée, pas par une fenêtre de complétion.
- **Fault injection :** 413 body trop grand, 400 JSON invalide, 429 quota et abort client observés ; coupure synthétique : 503, lenteur : 429/504 et readiness 503, puis readiness 200/restauration avec 2 000 succès validés par phase. Pas de qualification DB réelle ni de redémarrage sous charge dans cette campagne.
- **RSS échantillonnée :** serveur **46,69–74,48 MiB**, driver **29,06–133,77 MiB** ; observations périodiques, pas pics continus. À l'issue des trois phases idle, RSS serveur **64,95 / 56,06 / 66,83 MiB** : baisse pendant les deux premières (environ **66,97 → 64,95**, puis **56,36 → 56,06 MiB**), plateau à **66,83 MiB** pendant la troisième. Ni retour garanti au niveau initial, ni tendance monotone entre répétitions, ni absence de fuite démontrée. À l'idle : dépendance raw **0**, handlers **0**, active HTTP **1**, la requête d'échantillonnage elle-même.
- **CPU :** deltas `process.cpuUsage` normalisés à **un cœur**, donc valeurs > 100 % possibles ; intervalles corrigés propres aux snapshots de chaque processus (`serverEnd.at-serverStart.at`, `driverEnd.at-driverStart.at`), pas durée générique de phase. Le tick lateness 2 ms est un proxy de lag **driver**, pas de lag event loop serveur.
- **Logging :** dernier résumé idle : **366 133 lignes parsées, 0 échec de parsing, 0 événement inattendu** ; diagnostics bornés. Ce sink ne qualifie pas le débit d'un collector.

**Preuves conservées séparément :** [raw R2 gzip](./evidence/perf-01-local-characterization-2026-10-07-r2.raw.json.gz), **7 393 669 octets compressés**, SHA-256 `59b0c1f15d93a853496317eab715bdfd2c6a8187ff8dc2b7096e66d4d0ff3fac` ; **51 794 800 octets décompressés**, SHA-256 `cb380a7f59103ee9609a8d2b51b32e47c9b2c063ef9cc5df57caca1c45ab75aa`, **365 566 échantillons de latence**. Le résumé rapporte une vérification des octets/hashes et de l'égalité des champs avant publication ; cette mise à jour lit uniquement le résumé, sans ouvrir le gzip ni rejouer la campagne. Provenance d'arbre source sale, inventaire/hash et texte/diff de campagne conservés selon le résumé : pas une qualification de release/clone propre.

**Historique préservé :** [ancien résumé](./evidence/perf-01-local-characterization-2026-10-07.json) et [ancien raw gzip](./evidence/perf-01-local-characterization-2026-10-07.raw.json.gz), inchangés, pas référence métrique de cette caractérisation historique. Arrivées terminales fabriquées par schedule inclusif, population latence status-only différente des comptes avec validation body par longueur, CPU divisé par durée de phase plutôt que par intervalles snapshots, sink logging sans diagnostics parsés : ne pas réinterpréter rétroactivement ces chiffres comme R2.

**Acceptation exacte à préparer :** figer **avant** campagne confirmatoire les seuils propres au workload et l'environnement/configuration (latence, succès/erreurs/drops, RSS idle, ressources raw et récupération), puis réaliser des répétitions plus longues avec observations idle et confronter le rapport aux seuils préétablis. Ne pas choisir les budgets après coup à partir de R2. Le redémarrage sous charge reste différé et explicitement non prouvé. **Validation finale du 2026-10-07 réussie : 366 tests/39 fichiers, référence globale historique** ; les **353 tests/36 fichiers** et types/smokes OBS-02 restent une référence historique, pas validation globale des changements PERF-01. G2/production non acceptés, G1 toujours en revue ; ensuite OPS-01.

Mesurer débit, erreurs, latence p50/p95/p99, RSS, CPU, connexions et comportement sous saturation. Définir les seuils pour une application représentative ; ne pas annoncer un débit universel.

Un benchmark doit joindre Bun, OS/architecture, matériel, concurrence, payload, durée, échauffement, commit ou hash d'artefact et configuration. Comparer des fonctionnalités équivalentes, pas une route nue à une API validée.

Tester trafic nominal, dépassement de body, JSON invalide, refus de quotas, base lente, base coupée, client interrompu et redémarrage sous charge. Mesurer la récupération et la mémoire après retour au calme.

Les métriques actuelles contiennent des préfixes OIDC et des URI spécifiques. Ne pas construire un dashboard générique sur ces noms avant la refonte et une migration documentée.

## Livraison et rollback

Avant promotion : candidate installable, smoke des routes/probes, rapport de tests, note des ruptures et essai de retour à la version précédente.

Commencer par une application pilote non critique. Une migration de base relève de l'application ; le rollback du framework ne restaure pas automatiquement ses données.

Le Dockerfile de l’exemple OPS-01 local est présent et exécuté en R3 (acceptation étroite ci-dessus). Aucun manifeste Kubernetes ni CI de qualification production n’est fourni ; un exemple YAML seul ne serait pas une preuve de déploiement.

## Preuves à archiver par release

| Preuve | Résultat attendu |
|---|---|
| Archive + empreinte | Installation indépendante reproductible |
| CI unité/types/distribution | Zéro erreur sur la matrice annoncée |
| Tests réseau et fault injection | Drain, limite body, récupération démontrés |
| Rapport de charge | Environnement et seuils explicites |
| Audit de dépendances/sécurité | Aucun risque critique non accepté |
| Smoke et rollback pilote | Parcours métier intact après retour arrière |

## Vérification locale disponible

```sh
bun --version
bun run test
bun run typecheck
bun run test:package
```

Ces commandes sont des premières vérifications, pas les gates complets ci-dessus. Le [suivi](./suivi.md) indique les preuves encore absentes.
