# Stele

> A minimal, modular HTTP framework for [Bun](https://bun.sh).

Stele est la structure centrale d'une plante — le tube conducteur invisible qui achemine tout. Ce framework applique la même philosophie : un noyau solide, sans superflu, qui achemine les requêtes de l'entrée jusqu'au handler, avec des primitives de cycle de vie et d'exploitation à consolider.

**État 0.1.0 : G0 réaccepté sur a7654c7 (Bun 1.4.2/macOS arm64), non qualifié production.** Le noyau n'importe plus de sources applicatives et une archive candidate s'installe, se type et exécute un smoke HTTP hors workspace. Le lifecycle sous panne et la publication registry restent à qualifier. Voir l'[audit](../../docs/audit.md), les [contrats cibles](../../docs/contrats-framework.md) et les [gates](../../docs/suivi.md).

## LIFE-02 — readiness acceptée sur périmètre étroit, 2026-10-07

`HealthModuleOptions.isReady?: () => boolean` contrôle l'admission avant/après les probes, hors cache. Sans option : readiness dépendances seulement, 200 sans probe déclarée, pas de garantie lifecycle. `createApplicationContainer(routesFilePaths, routeHandlers, { isReady })` expose publiquement le guard partagé sur le handler injecté `health.ready` ; l'application possède et pilote cet état. Sans option ou sans handler, wiring inchangé ; `health.live` reste indépendant.

La composition interne applique automatiquement ce guard avec un état par application : fermé pendant startup/rollback, ouvert après succès seulement, fermé synchroniquement par stop avant toute attente. Un stop demandé pendant startup empêche la réouverture. Cette composition reste interne, non distribuée dans l'archive ; le Kernel seul ne pilote pas l'admission et ce guard ne bloque pas toutes les routes métier.

Probes parallèles, budget/cache par défaut 750/250 ms. Une opération raw garde un seul outcome borné et un seul timer jusqu'au règlement réel ; les retries après timeout ne créent ni opération driver, timer ni subscriptions supplémentaires sur la Promise pendante. Timeout = attente bornée, pas annulation ; règlement tardif puis expiration du cache permettent une nouvelle opération. **Toute résolution, même false, est intentionnellement un succès : signaler une panne par throw/rejet.**

Tests source inspectés : 100 retries séquentiels après timeout, puis règlement tardif réussi/rejeté ; vrai Kernel sur sockets avec admission manuelle ; composition via Bun server gated avec admission automatique, startup/drain, stop pendant startup, rollback, isolation, panne 503/récupération et requête en vol, liveness indépendante. Ce contrôle source ne prouve pas l'absence générale de fuites mémoire ; les qualifications r2 complémentaires sont distinguées ci-dessous.

**Preuves r2 du 7 octobre 2026 :** [archive publique, 54 assertions réussies](../../docs/evidence/life-02-packed-readiness-2026-10-07-r2.json), installation isolée/frozen, types consommateur et vrai HTTP Bun : probes synthétiques, admission explicitement possédée par l'application, startup/drain, panne/récupération et bornes ciblées du travail raw. Séparément, [API publique source avec Redis réel](../../docs/evidence/life-02-redis-qualification-2026-10-07-r2.json) : Redis 7.4.9/ioredis 6.0.0, trois stop/start du même client, pause avec 32 requêtes concurrentes + 5 retries pour un seul PING raw, récupération et connexion nommée 1 → 0, sans reconnect pendant 1 s après disconnect. Observation étroite, pas absence exhaustive de fuites ; pas de scénario combiné packed + Redis réel ni de qualification de la composition automatique par l'archive.

**Validation globale finale rapportée par le parent — 7 octobre 2026 :** `CI=1 bun run test`, **295 tests réussis/35 fichiers réussis**, à **22:46:47**, durée **3,37 s** ; typechecks core/CLI, `verify-package.ts`, `verify-scaffold.ts --packed-cli` et `git diff --check` réussis. Référence historique de validation finale LIFE-02 (295/35). **288 tests/34 fichiers** (22:14:51, 3,31 s), types et smokes réussis : baseline historique ; **7 tests du nouveau helper cleanup réussis**, preuve ciblée distincte. Aucune nouvelle exécution par cette mise à jour documentaire. Décision de clôture du **2026-10-07** : **LIFE-02 accepté sur périmètre étroit**, recommandation de l'audit communiqué retenue, sans écart requis sur les critères exacts (readiness false pendant startup/drain, 503 en panne, récupération et probes/attentes bornées) ; DB réelles et déploiement non qualifiés. LIFE-03 conserve son acceptation étroite ; les mentions « en cours » LIFE-03 ci-dessous sont historiques. Aucune acceptation G2/production.

**Limites de preuve :** contrôle documentaire en lecture seule de 54 assertions et hash du consommateur identique à la preuve packed r2, sans rejeu. Archives/locks temporaires non conservés : pas de garantie de reproduction identique. Inventaire de hashes des sources Redis absent : pas de provenance source exacte revendiquée. Caveat historique du volume anonyme conservé dans [Production](../../docs/production.md#life-02--preuves-r2-et-reproduction). **Suite : OBS-02**, tokens/cookies/PII et corrélation erreur/request ID sans body sensible. G2/production non acceptés ; G2 dépend toujours de G1, encore en revue pour ses travaux engagés.

## OBS-02 — safe logging source tranche (in progress)

`createLogger` enables Pino safe mode when `NODE_ENV=production`: fixed events/categories, standard HTTP method/status and validated correlation, with an allowlist that drops unknown fields. HTTP framework events omit raw paths (`pathname`), query, body, headers, error messages/stacks/causes and application error codes. Error objects and causes are not mutated. Direct `PinoLoggerAdapter` construction requires `safe: true`; custom adapters are not automatically covered. Development redacts known structured sensitive fields only: arbitrary custom messages and free-form error text are outside that guarantee.

Public correlation keeps the historical contract: trim `x-request-id`, accept nonempty values of length ≤ 128; otherwise use the injected generator unchanged (default `crypto.randomUUID()`). Response headers and Problem Details keep the original public ID. Logs retain recognized UUIDs as `requestId`; all other IDs become `requestIdHash`, lowercase hex SHA-256 of the exact public ID in UTF-8. This is pseudonymization, not encryption: predictable IDs can be guessed with a dictionary.

**Output/dashboard migration:** remove `pathname` queries and use fixed events/categories plus method/status; search non-UUID public IDs using their computed `requestIdHash` instead of `requestId`. No public HTTP field is replaced by a hash.

**Final global validation observed by the parent — October 7, 2026:** `CI=1 bun run test`: **317 passing tests/36 passing files**, at **23:06:26**, duration **3.29 s**; core/CLI typechecks, `verify-package.ts`, `verify-scaffold.ts --packed-cli` and `git diff --check` passed. **Current global reference**; 295/35 remains the historical final LIFE-02 reference. No test rerun or packaged OBS-02 qualification is claimed by this docs-only update. Safe logging from an independently installed candidate archive remains the next evidence gap. OBS-02 is not fully accepted; LIFE-02/LIFE-03 retain their existing scoped acceptances, not G2/production acceptance. See [contracts](../../docs/contrats-framework.md#obs-02--contrat-de-la-tranche-source-en-cours) and [tracking](../../docs/suivi.md).

## Features

- ⚡ **Bun-native** — conçu pour `Bun.serve`, pas de polyfills
- 🧩 **Modules composites** — organisez votre app en modules avec lifecycle propre
- 💉 **DI container** — injection de dépendances async, sans décorateurs
- 🗺️ **Router** — file-based YAML routes + handlers programmatiques, params, wildcards, optional segments
- 🛡️ **Primitives d'exploitation présentes** — shutdown, limite de body, deadline, métriques et readiness avec probes injectables ; garanties à qualifier sous panne
- 📋 **Logger structuré** — Pino + InMemory adapter pour les tests
- ⚙️ **ConfigService** — env vars typées (`string`, `number`, `boolean`, `list`)

---

## Installation

Commande cible après publication. La disponibilité registry n'a pas été vérifiée ; seule l'archive candidate locale a passé le smoke d'installation indépendante.

```bash
bun add @stele/core
```

---

## Quick Start

```ts
import { Kernel } from "@stele/core";

const server = new Kernel();
await server.start();
// Server started on 0.0.0.0:4444
```

### Compatibilité Server / Kernel

`Kernel`, `createKernelApp`, `KernelApp` et `KernelOptions` sont les noms canoniques, disponibles depuis `@stele/core` et `@stele/core/kernel`. Les anciens noms `Server`, `createServerApp`, `ServerApp` et `ServerOptions`, ainsi que le sous-chemin `@stele/core/server`, restent des alias de compatibilité vers la même implémentation.

### Avec des modules

Extrait de composition des handlers, pas orchestration complète : les ressources doivent être démarrées et fermées par un propriétaire unique. Le cycle start/stop et les signaux doivent être qualifiés avant déploiement.

```ts
import { Kernel, CompositeApplicationModule } from "@stele/core";
import { MyModule } from "./my-module";

const app = new CompositeApplicationModule([new MyModule()]);
const handlers = await app.getRouteHandlers();

const server = new Kernel({ routeHandlers: handlers });
await server.start();
```

### Implémenter un module

```ts
import type { ApplicationModule, Handler, LifecycleResource } from "@stele/core";

export class MyModule implements ApplicationModule {
  readonly name = "my-module";

  async getRouteHandlers(): Promise<Record<string, Handler>> {
    return {
      "myHandler": async (req, ctx) => {
        return Response.json({ hello: "world" });
      },
    };
  }

  getResources(): readonly LifecycleResource[] {
    return [];
  }
}
```

### Routes YAML

```yaml
# src/conf/routes/routes.yml
routes:
  - method: GET
    path: /hello/:name
    handlerKey: myHandler

  - method: GET
    path: /health/live
    response:
      status: 200
      json: { status: "ok" }
```

### Erreurs HTTP

Les handlers peuvent lever une erreur publique typée :

```ts
import { HttpError } from "@stele/core";

throw new HttpError({
  status: 404,
  type: "https://example.com/problems/account-not-found",
  title: "Account not found",
  detail: "No account exists for this identifier.",
  code: "ACCOUNT_NOT_FOUND",
});
```

`HttpErrorInterceptor` produit un document RFC 9457 avec le content type `application/problem+json`, `cache-control: no-store` et `x-request-id`. Le champ `detail` est public : ne jamais y placer de secret. Toute erreur non typée devient une réponse 500 expurgée ; son message n'est jamais envoyé au client.

Le router refuse les doublons et les patterns ambigus pour une même méthode. `HEAD` utilise une route `HEAD` explicite ou, à défaut, la route `GET`, puis retire le body. Le header `Allow` est trié et inclut implicitement `HEAD` quand `GET` existe. Les middlewares suivent un ordre onion et ne peuvent appeler `next()` qu'une seule fois.

### Tests en mémoire

Le sous-chemin `@stele/core/testing` exécute le même container, router et intercepteur que le serveur sans ouvrir de port :

```ts
import { withTestApplication } from "@stele/core/testing";

const body = await withTestApplication(
  {
    routes: [
      { method: "GET", path: "/hello", handle: () => Response.json({ ok: true }) },
    ],
  },
  async (application) => {
    const response = await application.fetch(new Request("http://test/hello"));
    return response.json();
  },
);
```

`configureContainer` remplace les providers avant résolution. Les ressources des modules démarrent avant l'application et sont fermées après le callback, y compris si celui-ci échoue. Un échec de construction déclenche aussi le rollback.

---

## Architecture

```
@stele/core
├── kernel.ts                   # Kernel + createKernelApp
├── index.ts                    # Public API
├── DI/
│   ├── container.ts            # Container async DI
│   └── application-container.ts
├── router/
│   ├── definitions.ts          # Types: Handler, Middleware, Route…
│   ├── router.ts               # Router (matching, middleware chain)
│   └── routes-loader.ts        # Chargement YAML → Routes
├── modules/
│   ├── application-module.ts   # Interface ApplicationModule
│   ├── composite-application-module.ts
│   └── health-module.ts
├── resources/
│   └── lifecycle.ts            # LifecycleResource, DatabaseConnection…
├── http/
│   ├── http-error.ts
│   ├── http-error.interceptor.ts
│   └── request-resolver.ts
├── testing/
│   └── test-application.ts     # Harnais sans listener réseau
└── services/
    ├── config.service.ts       # Variables d'env typées
    ├── deadline.ts             # withDeadline(fn, ms)
    ├── metrics.ts              # Prometheus metrics
    ├── readiness.ts            # Readiness probe
    ├── production-environment.ts
    └── logger/
        ├── logger.ts
        ├── logger.contract.ts
        ├── logger.factory.ts
        ├── logger.adapter.ts   # Pino
        └── in-memory-logger.adapter.ts
```

---

## Configuration

Toutes les valeurs sont lues depuis `process.env` par défaut :

| Variable | Type | Défaut | Description |
|---|---|---|---|
| `HOST` | string | `0.0.0.0` | Adresse d'écoute |
| `PORT` | number | `4444` | Port HTTP principal |
| `METRICS_PORT` | number | `0` (désactivé) | Port Prometheus (`/metrics`) |
| `MAX_REQUEST_BODY_BYTES` | number | `16384` | Limite body (max 16 KB) |
| `ROUTES_FILE` | string (csv) | `src/conf/routes/routes.yml` | Fichier(s) de routes |
| `LOG_LEVEL` | string | `info` | Niveau de log |

---

## Contrats DI et serveur

- Les résolutions simultanées d'un singleton partagent une seule factory.
- Une factory rejetée n'est pas mise en cache et peut être retentée.
- Réenregistrer un provider invalide son singleton. Une ancienne résolution déjà en cours peut encore répondre à son appelant, mais ne remplace jamais la nouvelle valeur. Son disposer reste conservé : ancienne et nouvelle instances sont nettoyées au prochain `dispose()`.
- Les cycles entre résolutions racines concurrentes sont rejetés ; partager une dépendance en cours sans cycle reste autorisé.
- `Container.dispose()` attend toutes les factories déjà engagées, même transientes pouvant créer des dépendances singleton, puis nettoie les singletons acquis. Les instances transientes elles-mêmes restent hors du disposal automatique. Sans budgets opt-in, il ne fournit ni deadline ni annulation : une factory qui ne termine pas peut bloquer l'arrêt. Les dispose simultanés partagent le même résultat. Les nouvelles résolutions publiques pendant le nettoyage rejettent avec `Container is disposing` ; les factories déjà actives peuvent finir leurs dépendances. Register pendant dispose est également refusé sans mutation. Après arrêt terminé, de nouvelles instances peuvent être résolues.
- Les appels concurrents à `Kernel.start()` et `Kernel.stop()` sont sérialisés. Un `stop()` demandé pendant le démarrage attend celui-ci, puis ferme les listeners.
- Si le listener métriques échoue au démarrage, le listener HTTP principal est fermé avant propagation de l'erreur.

- Le composite et la composition applicative sérialisent également start/stop : stop attend un démarrage en cours et start attend un arrêt en cours. Les appelants d'un démarrage partagé reçoivent le même succès ou échec. Après rollback terminé, un retry explicite est possible. Si stop échoue, un start déjà en attente reçoit cette erreur. Après un échec serveur avec travail pending ou état inconnu, un stop retry réussi est requis avant tout restart.
- L'application composée ferme le serveur, les ressources modules puis les services DI, en arrêt comme en rollback. Après un échec serveur, elle conserve modules/DI sauf si `hasPendingWork()` rapporte explicitement `false` ; une méthode absente est traitée conservativement. Un objet doit avoir un seul propriétaire de nettoyage : module ou DI. Utiliser `application.stop()` pour cet arrêt complet ; `container.dispose()` seul ne ferme pas le serveur.
- L'arrêt composé invalide les caches DI. Ne pas réutiliser une référence de service fermée ; résoudre à nouveau les dépendances au redémarrage. Sans budget startup interne opt-in, un démarrage bloqué peut retarder stop. La sérialisation seule ne fournit aucune annulation ; le budget de composition interne décrit ci-dessous borne l'attente sans annuler le travail.

- Le harnais `@stele/core/testing` ferme ses modules puis les services DI ; le rollback couvre aussi une configuration ayant acquis un service avant d'échouer. Les close concurrents partagent le nettoyage et les erreurs sont conservées.

### LIFE-03 : drain HTTP en cours de qualification

`new Kernel({ shutdownTimeoutMs: 10_000 })` définit le budget de drain HTTP (entier positif ; défaut 10 secondes). À expiration, le Kernel signale l'annulation aux handlers actifs, force la fermeture des connexions et remonte l'erreur. Les handlers doivent écouter `request.signal` pour coopérer ; le signal client reste transmis après lecture du body POST.

Le drain suit les handlers et les bodies de réponse. Pour une production asynchrone, enregistrer `trackResponseWork(response, promise)` (exporté par `@stele/core/kernel`) **avant de retourner la réponse**, avec une promesse couvrant tout le travail du producteur. Un travail suivi non coopératif reste pending jusqu'à son règlement réel ; timeout et fermeture du transport ne l'annulent pas.

Un body non suivi actif au timeout ou retourné à/après celui-ci place définitivement ce Kernel en quarantaine : ni restart ni stop retry ne prouvent la fin du travail caché. La composition conserve ses dépendances et bloque restart après stop échoué tant qu'un stop retry ne réussit pas, sauf rapport explicitement `hasPendingWork() === false`. Le composite expose `hasPendingCleanup()` et refuse start ainsi que stop retry si une fermeture de ressource survit encore à son timeout, sans réinvoquer le stop de la ressource. La composition conserve aussi la DI pendant ce cleanup tardif, en arrêt normal et en rollback startup. Après règlement réel, un stop retry réussi dispose la DI exactement une fois et autorise restart ; le seul règlement ne suffit pas à débloquer la composition.

LIFE-03 reste en cours/non accepté : quatre scénarios SIGTERM/SIGINT sous trafic sont prouvés dans une fixture source en processus enfant, distincte des templates empaquetés. Les budgets DI et startup interne sont désormais implémentés sur leurs périmètres respectifs ; la validation globale parent de la nouvelle tranche startup est réussie (263 tests/31 fichiers), sans lever la qualification restante décrite ci-dessous. Le budget HTTP ne couvre pas startup ou dispose DI ; cette tranche n'est pas production-ready.

Le serveur ne possède pas les handlers de signaux du processus ; l'application ou le scaffold reste l'orchestrateur de SIGTERM/SIGINT et de ses ressources.

## Qualification de l'archive

```bash
# Depuis la racine du dépôt
bun run packages/core/scripts/verify-package.ts
```

Cette commande construit l'archive, contrôle sa liste de fichiers, l'installe dans une application temporaire hors workspace, lance son typecheck puis un smoke HTTP.

## License

MIT déclaré dans le manifest et matérialisé dans `LICENSE`. Le détenteur des droits confirme que Stele est du code original et autorise sa distribution sous licence MIT.

## LIFE-03 — budgets DI opt-in et startup interne (7 octobre 2026, en cours)

Cette tranche implémente `ContainerOptions` et `ContainerTimeoutError`, exportés depuis `@stele/core` et `@stele/core/DI`. `new Container({ acquisitionTimeoutMs, disposeTimeoutMs })` active des budgets distincts ; sans options, aucune deadline DI nouvelle. Les valeurs doivent être des entiers strictement positifs, au plus 2 147 483 647 ms.

- Acquisition : budget total par résolution racine publique, incluant ses dépendances, et non un budget renouvelé par dépendance. Le timeout ne tue pas la factory : travail brut, acquisitions tardives, ownership et rejets tardifs restent suivis.
- Disposal : budget total de l’attente publique, incluant acquisitions déjà engagées puis tous les disposers, et non un budget par disposer. `pendingDisposal` expose le résultat réel sans deadline, retenu après timeout même une fois réglé. Les nouvelles résolutions et inscriptions restent refusées jusqu’à finalisation par un retry explicite de `dispose()`, qui rapporte aussi les erreurs réelles de cleanup sans réinvoquer les disposers.
- Composition interne : `containerOptions` transmet ces options au container. Arrêt et rollback startup restent en quarantaine après timeout DI ; le règlement réel seul ne permet pas restart. Un retry de `application.stop()` doit finaliser la DI et rapporter son résultat réel. Les modules disposent encore de la DI pendant leur propre fermeture, avant le début du disposal DI. Un échec réel terminé est rapporté sans conserver artificiellement une quarantaine après libération de l’ownership.
- Limite de wiring : `createApplicationContainer` expose actuellement config/logger, pas ces budgets ; aucun changement de cette factory DI dans cette tranche. Le budget total startup est désormais implémenté dans la composition interne uniquement (contrat et preuve ciblée ci-dessous). Aucun timeout ne garantit la terminaison d’une opération non coopérative.

Preuve historique ciblée de l’intégration DI : 18/18 tests composition (4 scénarios gated DI + 14 concurrence), typecheck des deux packages réussis. Validation élargie : 122/122 tests composition/modules/DI, typecheck des deux packages, smoke archive installé hors workspace (types publics, identité de l’erreur, deadlines acquisition/disposal et finalisation unique) et contrôle whitespace réussis. LIFE-03 reste en cours/non accepté ; les mentions précédentes de budgets DI non implémentés sont historiques, et aucune qualification production nouvelle n’est revendiquée.

**Validation historique DI rapportée par le parent — 7 octobre 2026, avant la tranche startup :** `CI=1 bun run test` : **241 tests réussis / 30 fichiers réussis**, observés à **20:38:18**, durée **3,31 s**. Typecheck des deux packages, `verify-package.ts`, `verify-scaffold.ts --packed-cli` et `git diff --check` réussis. La régression de réouverture atomique du container est corrigée et couverte par **quatre tests de régression** (distincts des quatre scénarios gated de composition). Cette preuve historique remplaçait alors les comptes intermédiaires ; elle ne valide pas la nouvelle tranche startup ni l’arbre courant, et ne constitue aucune nouvelle qualification depuis clone propre ou production. LIFE-03 reste **en cours/non accepté** : le **budget total startup interne est implémenté, avec validation globale parent réussie (263 tests/31 fichiers) et qualification encore attendue** ; les budgets DI opt-in acquisition/disposal sont implémentés, sans annulation du travail réel.

### Budget total startup de la composition interne

`ApplicationCompositionOptions.startupTimeoutMs?: number` est désormais implémenté dans `packages/core/composition/application.composition.ts`. Option absente : aucune deadline startup nouvelle. Option présente : entier de **1 à 2 147 483 647 ms**, sinon `createApplicationComposition` lève une `RangeError` avant création du container.

- Une seule attente publique de `application.start()` est bornée, depuis le début de son opération de démarrage : acquisition des ressources, construction des handlers, création/démarrage du serveur et attente du rollback éventuel. Le budget n'est renouvelé ni par phase ni par ressource ; il ne couvre pas la résolution préalable du service `application`. Les starts concurrents partagent le même résultat. Le timer est nettoyé au règlement de l'attente publique ; un succès ou échec précoce conserve son résultat.
- L'expiration rejette avec `StartupTimeoutError`, mais **n'annule pas le travail brut**. Acquisition, démarrage serveur ou rollback déjà engagé restent suivis ; ressources et DI ne sont pas libérées sous ce travail. Le rollback réel ferme serveur, ressources puis DI selon les gardes de quiescence existantes, sans double cleanup.
- Les gardes vérifient la deadline aux frontières des étapes : aucune ressource suivante, aucun module de handlers suivant ni démarrage serveur suivant n'est admis après expiration dans cette opération. Si l'application rejoint un `modules.start()` déjà engagé ailleurs, sa garde contraint aussi cette acquisition partagée ; elle est retirée à la fin de l'opération, sans contaminer les retries futurs. Les constructions concurrentes de handlers restent indépendantes, chacune avec sa propre garde. Ce n'est pas une interdiction générale des résolutions DI nécessaires au travail déjà actif.
- Après timeout, `application.stop()` (y compris demandé pendant start) et ses retries rejettent promptement si le startup/rollback réel reste actif, plutôt que d'attendre indéfiniment ou de disposer prématurément la DI. Une fermeture de module ou DI encore pending conserve également son ownership. Les erreurs tardives de startup/rollback et cleanup restent observables lors des retries de stop ; un retry qui les rapporte échoue. Le règlement réel seul ne lève pas la quarantaine : **une finalisation explicite et réussie de `application.stop()` est requise avant restart**.
- **Périmètre interne uniquement** : `createApplicationComposition`, `ApplicationCompositionOptions` et `StartupTimeoutError` ne sont pas exportés par `packages/core/index.ts` ni par les sous-chemins du manifest ; `composition/` est absent de la liste `files` de l'archive. Ce n'est donc ni une option racine publique de `@stele/core`, ni une option de `KernelOptions`, de `createApplicationContainer` ou des templates empaquetés.

**Preuve ciblée startup — 7 octobre 2026 :** `bun --bun vitest run packages/core/composition/__tests__/startup-budget.test.ts` : **22/22 tests, 1 fichier réussi** (20:51:51). Validation des valeurs, budget cumulé, trois phases gated, succès/rejets tardifs, rollback serveur/composite, startup partagé externe, gardes handlers, timers et retries sont couverts. Cette preuve ciblée est distincte de la validation complète rapportée par le parent ci-dessous.

**Validation finale de la tranche startup rapportée par le parent — 7 octobre 2026 :** `CI=1 bun run test` : **263 tests réussis / 31 fichiers réussis**, observés à **20:51:08**, durée **3,28 s**. Les typechecks des deux packages, le smoke archive core `verify-package.ts`, le smoke CLI empaqueté `verify-scaffold.ts --packed-cli` et `git diff --check` sont tous rapportés réussis. Cette preuve globale remplace l'attente de validation parent et devient la référence courante ; les **241 tests/30 fichiers** restent une preuve historique avant startup, et les **22/22 tests** une preuve ciblée distincte. Aucune nouvelle qualification depuis clone propre ni qualification production n'est revendiquée ; LIFE-03 reste **en cours/non accepté**.

**Qualification restante :** LIFE-03 reste **en cours/non accepté**, G2 non qualifié production. Les budgets startup interne, acquisition/disposal DI et drain HTTP sont implémentés sur leurs périmètres distincts ; ils ne constituent pas un budget global de terminaison du processus. Un timer ne peut pas préempter du travail synchrone bloquant l'event loop, ni terminer une opération non coopérative. La politique de sortie à budget dépassé et la marge de grace period relèvent encore de la qualification application/infrastructure décrite dans `docs/production.md` (sections « Responsabilités » et « Arrêt »). La validation globale de cette tranche est désormais rapportée réussie ; elle ne supprime pas la distinction entre fixture source sous signaux/trafic et templates CLI empaquetés, ni les critères G2 déjà documentés dans `docs/suivi.md` et `docs/production.md` : readiness/récupération, logs sûrs, charge/fault injection et déploiement/rollback pour un scénario précis. Aucun nouveau backlog ni acceptation production n'est déduit des 22 tests.
