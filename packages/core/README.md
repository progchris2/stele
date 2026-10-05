# Stele

> A minimal, modular HTTP framework for [Bun](https://bun.sh).

Stele est la structure centrale d'une plante — le tube conducteur invisible qui achemine tout. Ce framework applique la même philosophie : un noyau solide, sans superflu, qui achemine les requêtes de l'entrée jusqu'au handler, avec des primitives de cycle de vie et d'exploitation à consolider.

**État 0.1.0 : non qualifié production.** L'import public échoue dans l'environnement audité et des couplages applicatifs restent présents. Voir l'[audit](../../docs/audit.md), les [contrats cibles](../../docs/contrats-framework.md) et les [gates](../../docs/suivi.md).

## Features

- ⚡ **Bun-native** — conçu pour `Bun.serve`, pas de polyfills
- 🧩 **Modules composites** — organisez votre app en modules avec lifecycle propre
- 💉 **DI container** — injection de dépendances async, sans décorateurs
- 🗺️ **Router** — file-based YAML routes + handlers programmatiques, params, wildcards, optional segments
- 🛡️ **Primitives d'exploitation présentes** — shutdown, limite de body, deadline, métriques et readiness ; garanties à tester après découplage
- 📋 **Logger structuré** — Pino + InMemory adapter pour les tests
- ⚙️ **ConfigService** — env vars typées (`string`, `number`, `boolean`, `list`)

---

## Installation

Commande cible après qualification des artefacts. La disponibilité registry n'a pas été vérifiée ; le package actuel n'a pas encore passé de smoke d'installation indépendante.

```bash
bun add @stele/core
```

---

## Quick Start

```ts
import { Server } from "@stele/core";

const server = new Server();
await server.start();
// Server started on 0.0.0.0:4444
```

### Avec des modules

Extrait de composition des handlers, pas orchestration complète : les ressources doivent être démarrées et fermées par un propriétaire unique. Le cycle start/stop et les signaux doivent être qualifiés avant déploiement.

```ts
import { Server, CompositeApplicationModule } from "@stele/core";
import { MyModule } from "./my-module";

const app = new CompositeApplicationModule([new MyModule()]);
const handlers = await app.getRouteHandlers();

const server = new Server({ routeHandlers: handlers });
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

---

## Architecture

```
@stele/core
├── server.ts                   # Server + createServerApp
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
│   ├── http-error.interceptor.ts
│   └── request-resolver.ts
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

## License

MIT déclaré dans le manifest ; fichier LICENSE et provenance à confirmer avant distribution.
