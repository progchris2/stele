# Stele

> A minimal, modular HTTP framework for [Bun](https://bun.sh).

**Statut au 7 octobre 2026 : gate G0 réaccepté sur a7654c7, socle 0.1.0 non qualifié production.** Installation frozen depuis clone propre, 148 tests, typecheck, archive core et binaire CLI empaqueté sont qualifiés sur Bun 1.4.2/macOS arm64. Publication registry, autres plateformes et qualification production restent à réaliser. Voir l'[évaluation de maturité et marché](./docs/evaluation-marche.md) et le [suivi](./docs/suivi.md) avant installation ou déploiement.

```
🗿 create-stele
```

## LIFE-02 — readiness acceptée sur périmètre étroit, 2026-10-07

`HealthModule` accepte `isReady?: () => boolean` : admission contrôlée avant/après les probes, hors cache ; omission = dépendances seulement. La composition interne gère automatiquement un état par application, fermé pendant startup/rollback, ouvert après succès seulement et fermé synchroniquement par stop, sans réouverture si stop est demandé pendant startup. La factory publique `createApplicationContainer(..., { isReady })` expose le même guard partagé sur `health.ready`, mais laisse l'état à l'application. Liveness reste indépendante ; ce guard n'interdit pas toutes les routes métier.

Chaque probe raw conserve une seule opération, un seul outcome borné et un seul timer : les retries après timeout ne multiplient ni travail driver ni subscriptions retenues. Le timeout borne l'attente, pas le driver. **Toute résolution, même false, est volontairement un succès ; throw/rejet ou timeout signifie panne.** Tests source présents : 100 retries séquentiels puis règlement tardif réussi/rejeté ; vrai Kernel avec admission manuelle ; composition via Bun server gated avec admission automatique, startup/drain, rollback, stop pendant startup, 503/récupération, isolation et requête en vol.

**Preuves r2 du 7 octobre 2026 :** [archive publique, 54 assertions réussies](./docs/evidence/life-02-packed-readiness-2026-10-07-r2.json), vrai HTTP Bun, probes synthétiques et admission applicative explicite (startup/drain, panne/récupération et bornes ciblées du travail raw) ; séparément, [adaptateur source avec Redis réel](./docs/evidence/life-02-redis-qualification-2026-10-07-r2.json), Redis 7.4.9/ioredis 6.0.0, trois stop/start sur le même client, pause avec 32 requêtes concurrentes et 5 retries pour un seul PING raw, récupération et connexion nommée 1 → 0 sans reconnect pendant 1 s après disconnect. Cette observation n'est pas une preuve exhaustive d'absence de fuites, ni un scénario combiné packed + Redis réel.

**Décision de clôture — 2026-10-07 : LIFE-02 accepté sur périmètre étroit.** L'audit communiqué ne relève aucun écart requis sur les critères exacts : readiness false pendant startup/drain, 503 en panne, récupération et probes/attentes bornées ; recommandation d'acceptation retenue. Les **288 tests/34 fichiers** (22:14:51, 3,31 s), types et smokes réussis sont une baseline historique ; **7 tests du nouveau helper cleanup réussis**, preuve ciblée distincte. **Validation globale finale rapportée par le parent — 7 octobre 2026 :** `CI=1 bun run test`, **295 tests réussis/35 fichiers réussis**, à **22:46:47**, durée **3,37 s** ; typechecks core/CLI, `verify-package.ts`, `verify-scaffold.ts --packed-cli` et `git diff --check` réussis. Référence historique de validation finale LIFE-02 (295/35). Aucune nouvelle exécution par cette mise à jour documentaire. DB réelles et déploiement non qualifiés ; LIFE-03 accepté sur son périmètre étroit, sans acceptation G2/production. Voir le [contrat détaillé](./docs/contrats-framework.md#life-02--tranche-readiness-acceptée-sur-périmètre-étroit-2026-10-07).

**Limites de preuve :** contrôle documentaire en lecture seule de 54 assertions et hash du consommateur identique à la preuve packed r2, sans rejeu. Archives/locks temporaires non conservés : pas de garantie de reproduction identique. Inventaire de hashes des sources Redis absent : pas de provenance source exacte revendiquée. Caveat historique du volume anonyme conservé dans [Production](./docs/production.md#life-02--preuves-r2-et-reproduction). **Suite : OBS-02**, tokens/cookies/PII et corrélation erreur/request ID sans body sensible. G2/production non acceptés ; G2 dépend toujours de G1, encore en revue pour ses travaux engagés.

## OBS-02 — tranche logs sûrs en cours

Le logger Pino créé par `createLogger` en production applique une allowlist qui supprime les champs inconnus. Les événements HTTP sûrs utilisent des événements/catégories fixes et méthode/statut, sans chemin brut/query/body/headers, message/stack/cause ni code d'erreur applicatif. En développement, seuls les champs structurés sensibles connus sont expurgés ; les messages custom arbitraires et les loggers custom restent hors garantie.

Le contrat public `x-request-id` reste historique : trim, valeur non vide ≤ 128, sinon générateur injecté inchangé. Headers de réponse et Problem Details conservent l'ID original ; erreurs et causes sont préservées. Logs : UUID reconnu sous `requestId`, autre ID sous `requestIdHash` (SHA-256 UTF-8 de l'ID public exact, hex minuscule). Pseudonymisation, pas chiffrement : devinette par dictionnaire possible. Migrer les dashboards : `pathname` supprimé, recherche non UUID via `requestIdHash`.

**Validation globale finale observée par le parent — 7 octobre 2026 :** `CI=1 bun run test` : **317 tests réussis/36 fichiers réussis**, à **23:06:26**, durée **3,29 s** ; typechecks core/CLI, `verify-package.ts`, `verify-scaffold.ts --packed-cli` et `git diff --check` réussis. **Référence globale courante.** Aucun rejeu par cette mise à jour ; aucun rejeu ni preuve d'archive OBS-02 par cette mise à jour docs-only. Prochain écart : qualification des logs sûrs sur archive candidate installée hors workspace, scope et preuve à archiver. OBS-02 reste en cours ; LIFE-02/LIFE-03 restent acceptés sur leurs scopes, sans acceptation G2/production. Voir [contrats](docs/contrats-framework.md#obs-02--contrat-de-la-tranche-source-en-cours), [production](docs/production.md) et [suivi](docs/suivi.md).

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

**Prochaine qualification existante : OBS-02 — À qualifier.** Fixtures tokens/cookies/PII et corrélation erreur/request ID sans body sensible. Logs sûrs, charge/fault injection et déploiement/rollback restent des critères G2 distincts.
