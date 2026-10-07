# Stele

> A minimal, modular HTTP framework for [Bun](https://bun.sh).

Stele est la structure centrale d'une plante — le tube conducteur invisible qui achemine tout. Ce framework applique la même philosophie : un noyau solide, sans superflu, qui achemine les requêtes de l'entrée jusqu'au handler, avec des primitives de cycle de vie et d'exploitation à consolider.

**État 0.1.0 : G0 réaccepté sur a7654c7 (Bun 1.4.2/macOS arm64), non qualifié production.** Le noyau n'importe plus de sources applicatives et une archive candidate s'installe, se type et exécute un smoke HTTP hors workspace. Le lifecycle sous panne et la publication registry restent à qualifier. Voir l'[audit](../../docs/audit.md), les [contrats cibles](../../docs/contrats-framework.md) et les [gates](../../docs/suivi.md).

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
- `Container.dispose()` attend toutes les factories déjà engagées, même transientes pouvant créer des dépendances singleton, puis nettoie les singletons acquis. Les instances transientes elles-mêmes restent hors du disposal automatique. Il ne fournit ni deadline ni annulation : une factory qui ne termine pas peut bloquer l'arrêt. Les dispose simultanés partagent le même résultat. Les nouvelles résolutions publiques pendant le nettoyage rejettent avec `Container is disposing` ; les factories déjà actives peuvent finir leurs dépendances. Register pendant dispose est également refusé sans mutation. Après arrêt terminé, de nouvelles instances peuvent être résolues.
- Les appels concurrents à `Kernel.start()` et `Kernel.stop()` sont sérialisés. Un `stop()` demandé pendant le démarrage attend celui-ci, puis ferme les listeners.
- Si le listener métriques échoue au démarrage, le listener HTTP principal est fermé avant propagation de l'erreur.

- Le composite et la composition applicative sérialisent également start/stop : stop attend un démarrage en cours et start attend un arrêt en cours. Les appelants d'un démarrage partagé reçoivent le même succès ou échec. Après rollback terminé, un retry explicite est possible. Si stop échoue, un start déjà en attente reçoit cette erreur ; un nouveau start explicite peut être tenté après sa fin, hors opérations tardives non qualifiées.
- L'application composée ferme le serveur, les ressources modules puis les services DI, en arrêt comme en rollback. Un objet doit avoir un seul propriétaire de nettoyage : module ou DI. Utiliser `application.stop()` pour cet arrêt complet ; `container.dispose()` seul ne ferme pas le serveur.
- L'arrêt composé invalide les caches DI. Ne pas réutiliser une référence de service fermée ; résoudre à nouveau les dépendances au redémarrage. Un démarrage bloqué peut retarder stop : aucune annulation ou deadline de startup n'est fournie par cette sérialisation.

- Le harnais `@stele/core/testing` ferme ses modules puis les services DI ; le rollback couvre aussi une configuration ayant acquis un service avant d'échouer. Les close concurrents partagent le nettoyage et les erreurs sont conservées.

Le serveur ne possède pas les handlers de signaux du processus ; l'application ou le scaffold reste l'orchestrateur de SIGTERM/SIGINT et de ses ressources.

## Qualification de l'archive

```bash
# Depuis la racine du dépôt
bun run packages/core/scripts/verify-package.ts
```

Cette commande construit l'archive, contrôle sa liste de fichiers, l'installe dans une application temporaire hors workspace, lance son typecheck puis un smoke HTTP.

## License

MIT déclaré dans le manifest et matérialisé dans `LICENSE`. Le détenteur des droits confirme que Stele est du code original et autorise sa distribution sous licence MIT.
