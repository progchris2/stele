# Production : conditions de qualification

> Checklist cible, pas certification. Au 7 octobre 2026, G0 est réaccepté sur a7654c7 (Bun 1.4.2/macOS arm64), mais aucune qualification production n'est établie. Voir les risques actuels dans l'[évaluation de maturité](./evaluation-marche.md) et le [suivi](./suivi.md), distincts de l'audit historique.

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

**Limites de provenance et reproduction :** vérification documentaire en lecture seule de **54 assertions** et du hash du consommateur courant, identique au hash packed r2 archivé ; aucun rejeu des assertions. L'archive temporaire et le lock consommateur ne sont pas conservés : les hashes enregistrés ne permettent pas d'affirmer une reproduction identique. Le JSON Redis ne contient pas d'inventaire des hashes des sources : aucune provenance source exacte n'est revendiquée. Prochaine qualification existante : **OBS-02**, fixtures tokens/cookies/PII et corrélation erreur/request ID sans body sensible. **G2 reste non accepté et dépend de G1, encore en revue pour ses travaux engagés.**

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

**Prochaine qualification existante : OBS-02 — À qualifier.** Fixtures tokens/cookies/PII et corrélation erreur/request ID sans body sensible. Logs sûrs, charge/fault injection et déploiement/rollback restent des critères G2 distincts.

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

### OBS-02 — logs sûrs : tranche source en cours, pas qualification production

`createLogger` avec `NODE_ENV=production` active l'allowlist Pino sûre : événements normalisés fixes, catégories d'erreur fixes, méthode HTTP standard, statut, port/durée numériques et corrélation validée ; champs inconnus supprimés. Les événements HTTP framework n'incluent aucun chemin brut/query/body/headers, message/stack/cause d'erreur ou code d'erreur applicatif. Les erreurs/causes originales ne sont pas modifiées. Un adaptateur Pino direct nécessite `safe: true` ; les loggers custom ne sont pas automatiquement couverts. En développement, la redaction des champs structurés connus n'expurge pas les messages custom arbitraires ou tout texte libre.

Le contrat HTTP public reste inchangé : header `x-request-id` trimé non vide ≤ 128 accepté, sinon générateur injecté inchangé (UUID par défaut). Réponse et Problem Details gardent cet ID original. Logs : UUID reconnu → `requestId` ; autre ID → `requestIdHash`, SHA-256 UTF-8 de l'ID public exact en hex minuscule. Pseudonymisation et non chiffrement : un dictionnaire d'IDs prévisibles peut retrouver leur correspondance. Ne pas traiter ce hash comme une anonymisation.

**Migration exploitation :** retirer `pathname` des dashboards/recherches de logs, utiliser les événements/catégories fixes, méthode/statut, et calculer `requestIdHash` pour rechercher un ID public non UUID. Aucun hash ne remplace les headers ou champs Problem Details publics.

**Validation globale finale observée par le parent — 7 octobre 2026 :** `CI=1 bun run test` : **317 tests réussis/36 fichiers réussis**, à **23:06:26**, durée **3,29 s** ; typechecks core/CLI, `verify-package.ts`, `verify-scaffold.ts --packed-cli` et `git diff --check` réussis. **Référence globale courante.** Aucun rejeu par cette mise à jour ; aucune exécution nouvelle par cette mise à jour docs-only. Prochain écart : vérifier les sorties sûres depuis une archive candidate installée hors workspace, avec fixtures tokens/cookies/PII, corrélation UUID/non UUID et erreurs typées/inconnues ; archiver scope, configuration, empreinte d'artefact et résultats expurgés. Cette preuve d'archive OBS-02 n'est pas acquise ici. OBS-02 reste en cours, LIFE-02/LIFE-03 acceptés sur leurs scopes existants, G2/production non acceptés.

Mesurer débit, erreurs, latence p50/p95/p99, RSS, CPU, connexions et comportement sous saturation. Définir les seuils pour une application représentative ; ne pas annoncer un débit universel.

Un benchmark doit joindre Bun, OS/architecture, matériel, concurrence, payload, durée, échauffement, commit ou hash d'artefact et configuration. Comparer des fonctionnalités équivalentes, pas une route nue à une API validée.

Tester trafic nominal, dépassement de body, JSON invalide, refus de quotas, base lente, base coupée, client interrompu et redémarrage sous charge. Mesurer la récupération et la mémoire après retour au calme.

Les métriques actuelles contiennent des préfixes OIDC et des URI spécifiques. Ne pas construire un dashboard générique sur ces noms avant la refonte et une migration documentée.

## Livraison et rollback

Avant promotion : candidate installable, smoke des routes/probes, rapport de tests, note des ruptures et essai de retour à la version précédente.

Commencer par une application pilote non critique. Une migration de base relève de l'application ; le rollback du framework ne restaure pas automatiquement ses données.

Dockerfile, manifeste Kubernetes et CI ne sont pas fournis actuellement. Les ajouter seulement avec un smoke exécuté ; un exemple YAML seul n'est pas une preuve de déploiement.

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
