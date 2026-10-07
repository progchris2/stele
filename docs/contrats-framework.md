# Contrats cibles du framework

> Spécification proposée, pas référence d'API disponible. Chaque contrat doit avoir ses tests avant d'être annoncé comme livré. Voir [audit](./audit.md) et [suivi](./suivi.md).

## Frontières et API publique

Le core ne doit importer aucun namespace applicatif `@/…`. PostgreSQL, Redis et OIDC sont des intégrations optionnelles fournies par l'application ou un package séparé.

Les exports de package constituent l'API supportée. Les chemins internes ne doivent pas devenir des imports documentés. Les alias du tsconfig du dépôt ne doivent pas être nécessaires chez le consommateur.

Publier les sources TypeScript pour Bun est un choix possible. Compiler en JavaScript n'est pas une obligation ; dans les deux cas, tester le contenu exact de l'archive et sa résolution hors workspace.

## Cycle de requête

Ordre cible : contexte/request ID → protections globales et CORS → matching → middleware de route → validation → handler → finalisation de réponse. Les exceptions de tout le pipeline passent par la même frontière d'erreur.

Un middleware peut retourner une réponse sans appeler `next`. Un second appel à `next` doit être détecté. L'ordre, les exceptions et les réponses anticipées doivent être testés.

Les métriques et logs doivent couvrir aussi 404, 405, 413, preflight, refus middleware et 500. Une réponse streamée ne doit pas être consommée pour calculer ses métriques ; préciser si la durée mesure les headers ou la fin du flux.

## Routage

| Décision à contractualiser | Cible proposée | Preuve |
|---|---|---|
| Route statique / paramètre / wildcard | Priorité déterministe, indépendante de l'ordre des fichiers | Tests de collision et permutation |
| Doublon méthode + pattern | Échec au démarrage avec provenance | Test multi-modules/YAML |
| Chemin trouvé, méthode absente | 405 et `Allow` correct | Matrice de méthodes |
| HEAD | Politique explicite, pas de body sur le réseau | Test sur socket |
| Encodage invalide | Réponse contrôlée, aucune exception hors frontière HTTP | URL malformée |
| Slash final, query répétée, paramètres optionnels | Politique publiée avant stabilisation | Tests de chaque convention |
| YAML invalide ou handler inconnu | Échec avant écoute, jamais ignoré silencieusement | Fichier invalide + smoke startup |

Le typage des paramètres doit couvrir la grammaire réellement supportée. Ne pas annoncer un typage bout en bout si une chaîne YAML ou une conversion en `Record<string, string>` supprime l'inférence.

## Validation et body

Préférer un contrat Standard Schema avec adaptateurs testés ; ne pas imposer simultanément Zod et Valibot comme dépendances du noyau.

Valider body, params, query et headers dans un contexte typé distinct des données brutes. Une conversion doit être explicite : la chaîne `"false"` ne doit pas devenir vraie par coercition JavaScript implicite.

Distinguer JSON invalide (400), média non accepté (415), body trop grand (413) et violation de schéma (400 par convention proposée). Documenter les champs inconnus et les clés query répétées.

Limiter la lecture effective du body, pas seulement `Content-Length`. Tester absence de longueur, chunked, body interrompu et consommation unique. Ne pas imposer un parsing JSON aux routes streamées.

## Erreurs publiques

Adopter Problem Details, **RFC 9457**, qui remplace RFC 7807. Les exemples de classes `HttpError` de l'audit initial sont des propositions, pas des exports existants.

Contrat cible : `application/problem+json`, `type`, `title`, `status` et extensions documentées `code`/`requestId`. `detail` et les erreurs de champs sont filtrés ; `instance` ne doit pas exposer une URL contenant des secrets.

Une erreur connue n'autorise pas automatiquement la publication de son message ou de ses `details`. Les erreurs inattendues retournent un message générique et gardent la cause dans un log expurgé.

Tester 400/401/403/404/405/409/413/415/429/500/503, cohérence statut/body et headers spécifiques : `WWW-Authenticate`, `Allow`, `Retry-After` lorsque requis par le contrat.

## DI et lifecycle

Documenter token, scope, ownership et règle de remplacement avant d'ajouter du request scope. La résolution concurrente d'un singleton doit produire une seule instance et une seule initialisation.

Détecter les cycles et tokens manquants avec un diagnostic de dépendances. Décider si une factory échouée peut être retentée ; un cache de Promise rejetée ne doit pas créer une panne sans voie de récupération documentée.

### DI-02 — Contrat accepté, 7 octobre 2026

- Un cycle entre résolutions racines simultanées rejette toutes les résolutions concernées avec un diagnostic de cycle ; une dépendance partagée sans cycle reste autorisée et coalescée.
- `dispose()` ne doit pas annoncer la fin du nettoyage avant la fin de toutes les factories déjà engagées, y compris transientes pouvant acquérir des singletons, puis des disposers des instances singleton acquises. Le test ne fixe pas encore le résultat retourné à l'appelant d'une acquisition chevauchant dispose.
- Réinscrire un provider ne transfère pas silencieusement la responsabilité de l'ancienne instance à l'appelant : son résultat reste accessible à l'appelant initial, le nouveau cache est préservé et chaque instance acquise est disposée exactement une fois au plus tard au nettoyage du container.
- Ces règles ont été validées sous supervision et implémentées avec tests de régression. Elles changent l'ancien comportement qui abandonnait le disposer d'une instance remplacée ; toute acquisition singleton conserve désormais son nettoyage jusqu'à dispose. Une factory en cours est attendue par dispose, sans délai ni annulation implicite. Une erreur de factory reste portée par sa résolution ; dispose nettoie les instances effectivement acquises.
- Les dispose simultanés partagent la même promesse et le même résultat, y compris l'AggregateError de cleanup. Après un échec terminé, un dispose répété ne ferme pas de nouveau les mêmes instances.
- Pendant dispose, toute nouvelle résolution publique (y compris via la façade typée) rejette avec `Container is disposing`. Les resolvers de factories encore actives peuvent terminer leurs dépendances ; ceux d'une factory déjà terminée ne permettent pas d'acquérir de nouvelles ressources pendant cet arrêt. Les résolutions redeviennent possibles après dispose.
- Une acquisition rejetée conserve son erreur pour l'appelant mais n'interrompt pas le nettoyage des autres services. Register pendant dispose lève `Container is disposing` sans modifier les providers. Les acquisitions non coopératives et les délais restent réservés à LIFE-03 ; aucun budget runtime n'est ajouté.

Démarrer les ressources dans un ordre stable. En cas d'échec, fermer les ressources déjà acquises en ordre inverse. En arrêt, tenter chaque fermeture même si l'une échoue ; agréger les erreurs.

Un seul propriétaire orchestre signaux, drain HTTP et ressources. Aucun listener ni timer ne doit fuir entre deux tests.

### LIFE-01 — Contrat accepté, 7 octobre 2026

- Composite et composition partagent une opération pour les starts simultanés et une pour les stops simultanés. Tous les appelants d'un même démarrage reçoivent son résultat, y compris son échec.
- Stop pendant start attend sa fin puis nettoie ; start pendant stop attend la fermeture avant un nouveau démarrage. Le rollback est interne et ne réentre pas dans une opération publique qui attendrait le start courant.
- L'application composée nettoie serveur, ressources de modules et services DI dans cet ordre. Si stop serveur échoue, elle conserve modules/DI et bloque le redémarrage sauf si le serveur rapporte explicitement `hasPendingWork() === false` ; un stop réussi lors d'un retry permet le cleanup. Son arrêt et son rollback invalident les caches du container ; reprendre les services par résolution, pas par des références d'avant arrêt.
- Un objet possédé par un module ne doit pas recevoir aussi un disposer DI. Utiliser application.stop pour l'arrêt composé ; container.dispose seul ne ferme pas le serveur. Le harnais en mémoire ferme ses modules puis son container, même si une fermeture échoue ; close est coalescé et le rollback couvre la configuration échouée après acquisition d'un service.
- Stop demandé pendant un démarrage échoué attend le rollback sans double cleanup ; les appelants start gardent l'erreur originale. Le démarrage peut être explicitement retenté après rollback terminé.
- Si stop rejette, un start déjà en attente de ce stop reçoit également son erreur. Un retry explicite après fermeture terminée est autorisé. Cela ne prouve pas qu'une opération ayant dépassé une deadline est terminée.
- Les budgets existants des ressources ne sont pas des annulations. Start bloqué et opérations terminant après une deadline restent hors de cette preuve ; voir LIFE-03.

## LIFE-02 — tranche readiness acceptée sur périmètre étroit, 2026-10-07

- `HealthModuleOptions.isReady?: () => boolean` est une admission applicative optionnelle, indépendante des probes. Omission : readiness dépendances seulement (200 sans probe déclarée), pas une garantie lifecycle. Le contrôle précède les probes et suit leur attente : un retrait contourne les caches et impose 503 même à une requête déjà engagée. Liveness reste indépendante, sans probe de dépendance.
- La composition interne possède un état par application, initialement fermé, et applique automatiquement le guard partagé à `health.ready`. Elle ouvre seulement après succès du startup ; `stop()` ferme synchroniquement, avant toute attente, y compris pendant startup. Un stop déjà demandé empêche toute réouverture à la fin du startup ; échec et rollback gardent l'admission fermée. Cet état n'est pas global et ne constitue pas un blocage de toutes les routes métier.
- La factory publique `createApplicationContainer(..., { isReady })` expose le même guard pré/post sur le handler injecté `health.ready` ; elle ne pilote pas elle-même cet état. Sans option ou sans ce handler, le wiring reste inchangé ; `health.live` n'est pas enveloppé. La composition automatique reste interne et non distribuée dans l'archive.
- Une probe raw conserve une seule opération, un seul résultat borné partagé et un seul timer pendant toute sa durée réelle. Après timeout, les retries obtiennent false sans nouvelle opération, nouveau timer ni accumulation de subscriptions sur la Promise en attente. Le timeout borne l'attente, pas le driver ; le règlement tardif met à jour le cache et permet une nouvelle opération après expiration. Budgets/cache par défaut : 750/250 ms ; probes parallèles.
- **Contrat volontaire : toute résolution, même `false`, est un succès.** Throw/rejet ou timeout signifie échec. Un adaptateur DB/cache doit donc lever ou rejeter pour signaler une panne, pas retourner false.

Tests source présents : `integration-tests/readiness.integration.test.ts` utilise un vrai `Kernel` et des sockets avec admission manuelle ; `composition/__tests__/admission-network.test.ts` utilise un serveur Bun réel gated via `serverFactory` pour l'admission automatique, startup/drain, rollback, stop pendant startup, isolation, panne 503/récupération et requête en vol. Liveness reste 200 lorsque le serveur répond. Les tests unitaires incluent 100 retries séquentiels après timeout, sans nouveau timer ni subscriptions raw supplémentaires, puis règlement tardif réussi/rejeté. Ce contrôle ciblé de rétention n'est pas une mesure générale de fuite mémoire.

**Preuves r2 archivées — 7 octobre 2026 :** [archive publique](./evidence/life-02-packed-readiness-2026-10-07-r2.json), **54 assertions réussies**, installation isolée/frozen et types consommateur, vrai HTTP Bun avec probes synthétiques et admission explicitement pilotée par l'application : startup/retrait/drain, panne 503/récupération, liveness indépendante et travail raw borné. Cette preuve ne distribue ni ne qualifie la composition interne automatique ; les bornes ciblées de rétention ne prouvent pas l'absence générale de fuites mémoire.

L'[adaptateur Redis réel](./evidence/life-02-redis-qualification-2026-10-07-r2.json) qualifie séparément l'API publique source `Readiness` et ioredis **6.0.0** avec Redis **7.4.9**, Docker **29.4.0**, image épinglée, tmpfs sans volume Docker et port dynamique sur **127.0.0.1**. Même client pendant trois stop/start : 503/200 puis récupération 200 ; pause avec **32 requêtes concurrentes + 5 retries**, **un seul PING raw** actif ; récupération après unpause. Connexion nommée **1 → 0** après disconnect, sans nouvel événement reconnect pendant **1 s** (Redis arrêté) : observation étroite, pas absence exhaustive de fuites. Cleanup vérifié en **157 ms**, campagne **4,6 s**. Ce n'est pas un scénario combinant archive empaquetée et Redis réel ; ce scénario n'est pas ajouté comme critère obligatoire de clôture.

**Validation globale finale rapportée par le parent — 7 octobre 2026 :** `CI=1 bun run test`, **295 tests réussis/35 fichiers réussis**, à **22:46:47**, durée **3,37 s** ; typechecks core/CLI, `verify-package.ts`, `verify-scaffold.ts --packed-cli` et `git diff --check` réussis. Référence historique de validation finale LIFE-02 (295/35). Les **288 tests/34 fichiers** à **22:14:51** (**3,31 s**), types et smokes réussis sont une baseline historique avant cette qualification et les **7 tests réussis du nouveau helper de cleanup**, preuve ciblée distincte. Aucune exécution nouvelle par cette mise à jour documentaire. **Décision de clôture — 2026-10-07 : LIFE-02 accepté sur périmètre étroit**, suivant la recommandation de l'audit communiqué, sans écart requis sur les critères exacts (startup/drain fermés, 503 en panne, récupération, probes bornées). DB réelles et déploiement restent non qualifiés ; LIFE-03 conserve son acceptation étroite, sans acceptation G2/production.

Vérification documentaire en lecture seule : **54 assertions** dans la preuve packed r2 et hash du consommateur courant identique au hash archivé. Aucun rejeu. Les archives/locks temporaires ne sont pas conservés ; leurs hashes ne prouvent pas une reproduction identique. La preuve Redis n'inventorie pas les hashes des sources : pas de revendication de provenance source exacte. Le caveat historique du volume anonyme reste conservé dans [Production](./production.md#life-02--preuves-r2-et-reproduction). Prochaine qualification : **OBS-02**, tokens/cookies/PII et corrélation erreur/request ID sans body sensible. **G2 dépend de G1, encore en revue pour ses travaux engagés ; aucune acceptation production.**

## Deadlines et annulation

Une deadline borne l'attente ; elle ne tue pas une Promise ni une requête SQL. Propager un AbortSignal lorsque le contrat le permet, et définir le traitement des opérations qui ne coopèrent pas.

Tester rejet tardif, timer nettoyé, interruption client, startup et shutdown bloqués. Ne pas confondre timeout d'initialisation, de requête, de probe et d'arrêt.

### LIFE-03 — Accepté sur périmètre, 2026-10-07

- Kernel conserve le signal client après admission du body et le combine avec le signal de fermeture forcée pour les handlers actifs.
- `shutdownTimeoutMs` configure seulement le drain HTTP (10 000 ms par défaut). À expiration : abort coopératif, fermeture forcée, erreur remontée ; cela ne tue pas une promesse non coopérative.
- Le même Kernel refuse un restart tant qu'une ancienne promesse de handler reste active. Le composite refuse un restart tant qu'une fermeture de ressource ayant dépassé sa deadline reste réellement en cours.
- Le nettoyage des timers de `withDeadline` est directement asserté par les tests helper existants. Le polling du Kernel cesse après expiration même si l'opération originale termine plus tard : ce dernier constat repose sur l’inspection du code uniquement, pas sur une assertion directe du polling.
- Le drain suit le body de réponse ainsi que le travail explicitement enregistré via `trackResponseWork(response, promise)` **avant de retourner la réponse**. La promesse doit couvrir toute la production asynchrone ; une tâche suivie non coopérative reste pending jusqu'à son règlement réel, même après timeout.
- Un body non suivi encore actif au timeout, ou retourné à/après ce timeout, place définitivement ce Kernel en quarantaine : fermeture du transport ne prouve pas la fin du producteur. Un restart ou stop retry ne lève pas cette incertitude.
- La composition conserve le serveur, les modules et la DI après un stop échoué avec travail pending ou sans `hasPendingWork`. Seul un rapport explicitement false permet de nettoyer malgré l'erreur ; sinon un stop retry réussi est requis avant restart, même si le travail a entre-temps terminé. Cette règle couvre aussi le rollback de startup.
- Le composite expose `hasPendingCleanup()` et refuse aussi un stop retry tant qu'une fermeture réelle reste active après deadline. Il ne réinvoque pas le stop de cette ressource. La composition conserve la DI tant que ce cleanup est pending, en arrêt normal comme en rollback startup (y compris rollback interne du composite). Après règlement réel, un stop retry termine l'arrêt et dispose la DI exactement une fois ; restart reste bloqué jusqu'à ce retry réussi.
- Preuve signaux : `packages/core/integration-tests/signal-traffic.integration.test.ts` lance `fixtures/signal-traffic.ts` dans de vrais processus enfants Bun. Quatre scénarios couvrent SIGTERM/SIGINT, chacun en drain gracieux et timeout coopératif, avec handler lent et stream simultanément actifs. Ils vérifient la fin des deux travaux avant cleanup module puis DI, chacun exactement une fois, la sortie naturelle de code 0 dans une attente bornée et la réécoute HTTP sur le même port.
- L'entrypoint applicatif possède les handlers de signaux et coalesce l'arrêt ; en timeout coopératif, il observe l'erreur puis retente stop après règlement réel du travail suivi. Cette preuve historique utilise une fixture source ; elle est désormais complétée par la [qualification contrôlée du scaffold module empaqueté et instrumenté](./production.md). Les deux callbacks y rejoignent la même opération pending ; sorties naturelles 0/1 et escalade externe SIGKILL/137 sont distinguées. Le template ne force pas la sortie et `process.exitCode` ne termine pas les handles vivants. Aucune terminaison non coopérative par deadline JS n’est garantie.
- Validation historique avant la tranche startup, rapportée par le parent le 7 octobre 2026 : `CI=1 bun run test`, **241 tests/30 fichiers réussis**, à **20:38:18**, durée **3,31 s** ; typecheck des deux packages, `verify-package.ts`, `verify-scaffold.ts --packed-cli` et `git diff --check` réussis. Régression de réouverture atomique corrigée et couverte par quatre tests. LIFE-03 restait alors en cours/non accepté (statut historique avant clôture).
- Budgets totaux distincts et opt-in acquisition/disposal DI implémentés (contrat détaillé ci-dessous), séparés du drain HTTP. Le budget total startup est implémenté dans la composition interne uniquement ; sa preuve ciblée et la qualification restante sont détaillées ci-dessous. Conserver les opérations réelles et leur ownership jusqu’au règlement ; une deadline ne constitue pas une annulation et ne permet pas un cleanup/restart prématuré.

## Sécurité et observabilité

- CORS : allowlist, `Vary: Origin`, preflight et credentials ; jamais wildcard avec credentials.
- Proxy : aucun header IP transmis n'est fiable sans politique de proxies de confiance.
- Request ID public : conserver le contrat historique de l'intercepteur HTTP : `x-request-id` est trimé, accepté si non vide et de longueur ≤ 128, sans restriction UUID. Si absent, vide ou trop long, utiliser le générateur injecté inchangé (par défaut `crypto.randomUUID()`).
- Rate limit : stockage mémoire borné et expiré ; portée par processus publiée ; adaptateur partagé pour déploiement multi-instance.
- Headers : HSTS réservé au déploiement HTTPS ; CSP adaptée au contenu, pas une valeur universelle.
- Logs : masquer credentials, cookies, tokens et bodies sensibles ; ne pas loguer automatiquement un objet Request complet.
- Métriques : pattern de route, méthode et classe/statut bornés ; aucun identifiant utilisateur, query, URL brute ou tenant libre dans les labels.
- Tracing : interface optionnelle pour propagation ; aucun exporteur imposé au core.

### OBS-02 — contrat de la tranche source (en cours)

**Validation globale finale observée par le parent — 7 octobre 2026 :** `CI=1 bun run test` : **317 tests réussis/36 fichiers réussis**, à **23:06:26**, durée **3,29 s** ; typechecks core/CLI, `verify-package.ts`, `verify-scaffold.ts --packed-cli` et `git diff --check` réussis. **Référence globale courante.** Aucun rejeu par cette mise à jour documentaire. OBS-02 reste en cours : aucune qualification dédiée des logs sur archive candidate n'est archivée ; pas d'acceptation complète OBS-02, G2 ou production.

Les événements de l'intercepteur HTTP utilisent des messages fixes (`HTTP request`, `HTTP request rejected`, `Unhandled HTTP request error`), une méthode HTTP standard et, pour les erreurs, le statut et les catégories fixes `http_exception`/`unhandled`. Ils n'émettent ni chemin brut (`pathname`), query, body, headers, message d'erreur, stack, cause, ni code d'erreur applicatif. L'objet erreur et ses causes restent intacts ; leur omission des logs n'est pas une mutation.

La corrélation logue un ID de forme UUID reconnue sous `requestId`. Tout autre ID est représenté sous `requestIdHash` : SHA-256 des octets UTF-8 de l'ID public exact (après trim du header accepté), en hexadécimal minuscule. C'est une pseudonymisation, pas un chiffrement : des IDs connus ou prévisibles peuvent être devinés par dictionnaire. Le header de réponse `x-request-id` et le `requestId` des Problem Details conservent l'ID public original ; les headers et champs Problem Details existants ne sont pas remplacés par leur hash.

`createLogger` active le mode Pino sûr pour `NODE_ENV=production` : messages normalisés en événements fixes (message inconnu → `application_event`), allowlist de contexte (`port`, `durationMs`, `status` numériques finis, corrélation validée, méthode standard, catégories fixes), suppression des champs inconnus et des objets erreurs. `error()` ajoute le code fixe `INTERNAL_ERROR`, pas le code applicatif. L'adaptateur Pino construit directement nécessite `safe: true` ; un logger/adaptateur custom n'hérite pas automatiquement de cette garantie.

En développement, Pino expurge les champs structurés connus de credentials/cookies/tokens/password/email/body/headers ; les messages custom arbitraires, textes d'erreur et champs libres restent hors garantie d'expurgation. Le contrat sûr des événements HTTP ne signifie pas que tous les logs applicatifs sont sûrs.

Migration de sortie : retirer `pathname` des requêtes/dashboards de logs, utiliser les événements/catégories fixes et remplacer la recherche `requestId` non UUID par `requestIdHash` calculé sur l'ID public exact. Cette migration ne modifie pas le protocole HTTP public. Preuve source et limites d'acceptation : [suivi OBS-02](./suivi.md).

## Harnais de test

Cible : application en mémoire avec le même pipeline HTTP et lifecycle que la production, overrides DI explicites et fermeture garantie. `createTestApp` et `inject` restent à concevoir ; leurs signatures ne sont pas stabilisées.

Conserver des tests réseau séparés pour body limit Bun, streaming, HEAD, SIGTERM, drain et connexions interrompues. Un test en mémoire ne prouve pas ces propriétés.

## Vérification

Avant livraison d'un contrat : test positif, test de panne, test de types si pertinent, exemple consommateur hors monorepo et entrée de changelog. Commandes baseline : `bun run test` et `bun run typecheck`.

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

**Validation finale rapportée par le parent — 7 octobre 2026 :** `CI=1 bun run test` : **273 tests réussis / 32 fichiers réussis**, observés à **21:23:31**, durée **3,27 s**. Typechecks core et CLI, `verify-package.ts`, `verify-scaffold.ts --packed-cli --evidence docs/evidence/life-03-packed-qualification-2026-10-07.json` et `git diff --check` rapportés réussis. Cette validation était la référence globale à la clôture LIFE-03 ; la baseline historique LIFE-02 (288/34) et la validation finale historique LIFE-02 (295/35) sont précisées dans la tranche readiness ; **263 tests/31 fichiers** reste la preuve historique de la tranche startup à 20:51:08. Aucune nouvelle qualification depuis clone propre, acceptation G2 ou qualification production n’est déduite de ces résultats.

**Décision de clôture — 2026-10-07 : LIFE-03 accepté sur son périmètre étroit.** L’audit indépendant de clôture ne relève aucun écart requis sur les critères exacts : SIGTERM/SIGINT en processus enfant, requête lente et stream simultanés, dépassement de budget, nettoyage du timer helper et conservation de l’ownership jusqu’au règlement réel. Les preuves source et la qualification contrôlée empaquetée sont complémentaires. Référence globale existante rapportée par le parent : **273 tests/32 fichiers**, à **21:23:31**, durée **3,27 s**, avec types et smokes core/CLI réussis ; [JSON archivé](./evidence/life-03-packed-qualification-2026-10-07.json). Aucun test nouveau ni nouvelle exécution de ces validations n’est revendiqué par cette décision documentaire.

**Limites conservées :** Bun **1.4.2**, macOS **arm64** uniquement ; trafic contrôlé sur scaffold **module instrumenté**, pas sur template inchangé ni sur le template base. Le nettoyage du timer de `withDeadline` est directement asserté par les tests helper existants ; l’arrêt du polling Kernel est établi par inspection seulement, pas par une assertion directe équivalente. Le startup reste interne à la composition ; les budgets DI restent opt-in et ne sont pas câblés par `createApplicationContainer`. Le template ne programme aucun retry automatique. Le travail non coopératif relève d’un superviseur externe : SIGKILL/137 n’est pas un cleanup gracieux, et un timer JS ne préempte pas l’event loop. Cette acceptation ne vaut ni G2, ni qualification production, ni nouvelle campagne depuis clone propre, ni matrice Bun/plateformes.

**Prochaine qualification existante : OBS-02 — À qualifier.** Fixtures tokens/cookies/PII et corrélation erreur/request ID sans body sensible. Logs sûrs, charge/fault injection et déploiement/rollback restent des critères G2 distincts.
