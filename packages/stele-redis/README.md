# stele-redis

> Local candidate · version de travail. The commands below target the next release. Les commandes ci-dessous visent la prochaine publication.

Redis-backed quota store for Stele rate limiting. Uses [ioredis](https://github.com/redis/ioredis) with an atomic Lua script for exact distributed rate limiting. Requires Bun 1.4.2 or newer.

## Installation

```sh
bun add stele-core@^1.2.0 stele-redis@0.1.0
```

## Usage

Set `REDIS_URL` to your Redis connection URL (e.g. `redis://localhost:6379`).

```ts
import { Application, ConfigService } from "stele-core";
import { RedisQuotaStore } from "stele-redis";

class App extends Application {}

const app = new App({
  config: new ConfigService({ REDIS_URL: "redis://localhost:6379" }),
  rateLimit: {
    limit: 100,
    windowMs: 60_000,
    store: RedisQuotaStore,
  },
});
await app.listen(3000);
```

`RedisQuotaStore`:
- Uses an atomic Lua script (`INCR` + `PEXPIRE`) to increment and expire counters in a single round-trip.
- Returns 0 if the request is allowed, or the remaining TTL in milliseconds if rate-limited (causes a 429 response).
- Returns `rule.windowMs` when the Redis command fails (fail-closed with 429).
- Shares quota across all instances connected to the same Redis.

### Error handling

If Redis is unreachable, `consume()` returns `rule.windowMs`, which the framework interprets as an immediate retry-after delay. All requests will receive a 429 until Redis recovers. This is intentional: fail-closed for safety.

---

# stele-redis (français)

Stockage de quota Redis pour la limitation de débit de Stele. Utilise [ioredis](https://github.com/redis/ioredis) avec un script Lua atomique pour un rate limiting distribué exact. Nécessite Bun 1.4.2 ou plus récent.

## Installation

```sh
bun add stele-core@^1.2.0 stele-redis@0.1.0
```

## Utilisation

Définissez `REDIS_URL` avec l'URL de connexion Redis (ex. `redis://localhost:6379`).

```ts
import { Application, ConfigService } from "stele-core";
import { RedisQuotaStore } from "stele-redis";

class App extends Application {}

const app = new App({
  config: new ConfigService({ REDIS_URL: "redis://localhost:6379" }),
  rateLimit: {
    limit: 100,
    windowMs: 60_000,
    store: RedisQuotaStore,
  },
});
await app.listen(3000);
```

`RedisQuotaStore` :
- Utilise un script Lua atomique (`INCR` + `PEXPIRE`) pour incrémenter et expirer les compteurs en un seul aller-retour.
- Retourne 0 si la requête est autorisée, ou le TTL restant en millisecondes si le quota est dépassé (déclenche une réponse 429).
- Retourne `rule.windowMs` si la connexion est indisponible ou si Redis ne répond pas à la commande sous 750 ms. La requête est alors refusée avec le statut 429.
- Partage le quota entre toutes les instances connectées au même Redis.
