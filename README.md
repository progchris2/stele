# Stele

> A minimal, modular HTTP framework for [Bun](https://bun.sh).

**Statut au 7 octobre 2026 : gate G0 réaccepté sur a7654c7, socle 0.1.0 non qualifié production.** Installation frozen depuis clone propre, 148 tests, typecheck, archive core et binaire CLI empaqueté sont qualifiés sur Bun 1.4.2/macOS arm64. Publication registry, autres plateformes et qualification production restent à réaliser. Voir l'[évaluation de maturité et marché](./docs/evaluation-marche.md) et le [suivi](./docs/suivi.md) avant installation ou déploiement.

```
🗿 create-stele
```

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
