---
title: "Configuration et quotas"
description: "Configurez l’écoute, les origines autorisées, les limites et les paramètres des services."
---

L’écoute par défaut utilise `127.0.0.1:4444`. Définissez explicitement l’hôte dans un conteneur. `ConfigService` lit sa source à la construction. Injectez-le comme un service ou fournissez une instance à l’application pour rendre les tests reproductibles.

```ts
import { Application, ConfigService } from "stele-core";

class Api extends Application {}

const config = new ConfigService({ PORT: "4500", HOST: "127.0.0.1" });
const app = new Api({
  config,
  security: { allowedOrigins: ["https://client.example"] },
  rateLimit: { limit: 100, windowMs: 60_000, excludeHealth: true },
});
console.log(config.getNumber("PORT"), (await app.inspect()).routes.length);
```

## Options et variables d’environnement

Valeurs par défaut et options de Stele Core 1.2.0.

| Option | Variable | Défaut | Valeurs |
| --- | --- | --- | --- |
| `listen(port)` | `PORT` | 4444 | 0 à 65535, 0 choisit un port libre |
| — | `HOST` | `127.0.0.1` | Adresse d’écoute |
| `transport.maxRequestBodyBytes` | `MAX_REQUEST_BODY_BYTES` | 16384 | Entier positif en octets, dans la plage sûre |
| `transport.bodyTimeoutMs` | — | 5000 | Délai en ms pour lire le corps en mémoire |
| `transport.idleTimeoutSeconds` | — | 10 | De 0 à 255 s pour le serveur et les connexions |
| `transport.bufferRequestBody` | — | `true` | Avec `false`, le gestionnaire lit directement le flux |
| `transport.tls` | — | — | Options TLS transmises à `Bun.serve` |
| `formatError` | — | — | `(problem, headers) => Response`, format par défaut `application/problem+json` |
| `onError` | — | — | `(error, requestId)` pour les erreurs inattendues, hors `HttpException` |
| — | `METRICS_PORT` | 0 | 0 désactive, 1 à 65535 en boucle locale |
| `health` | — | `true` | Booléen, active les deux routes de santé |
| `probeBudgetMs` | — | 750 | 1 à 2147483647 ms par sonde |
| `probeCacheMs` | — | 250 | 0 à 2147483647 ms |
| `startupTimeoutMs` | — | 30000 | 1 à 2147483647 ms |
| `shutdownTimeoutMs` | — | 10000 | 1 à 2147483647 ms par phase |
| `rateLimit` | — | — | Désactivé par défaut. `limit` et `windowMs` exigent des entiers sûrs positifs |
| `rateLimit.maxClients` | — | 10000 | Entier sûr positif, stockage local uniquement |
| `rateLimit.excludeHealth` | — | `false` | Booléen, sondes GET intégrées uniquement |
| `rateLimit.trustedProxies` | — | `[]` | Adresses IP littérales |
| `security.cors` | — | `true` | Avec `false`, désactive le contrôle CORS intégré, les requêtes préliminaires et la réécriture des en-têtes |
| `security.rejectDisallowedOrigins` | — | `true` | Avec `false`, omet `Access-Control-Allow-Origin` pour une origine refusée et poursuit le traitement |
| `security.allowedOrigins` | `CORS_ALLOWED_ORIGINS` | `[]` | Origines HTTP(S) séparées par des virgules ou `*` seul |
| `security.credentials` | `CORS_ALLOW_CREDENTIALS` | `false` | Booléen, origines explicites pour les requêtes avec identifiants |
| `security.allowedMethods` | `CORS_ALLOWED_METHODS` | `GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS` | Méthodes séparées par des virgules |
| `security.allowedHeaders` | `CORS_ALLOWED_HEADERS` | `Content-Type, Authorization, X-Request-ID` | Noms séparés par des virgules |
| `security.contentSecurityPolicy` | `HTTP_CONTENT_SECURITY_POLICY` | `default-src 'none'; frame-ancestors 'none'` | Texte ASCII imprimable non vide |
| `security.permissionsPolicy` | `HTTP_PERMISSIONS_POLICY` | `camera=(), microphone=(), geolocation=()` | Texte ASCII imprimable non vide |
| `security.strictTransportSecurity` | `HTTP_STRICT_TRANSPORT_SECURITY` | `false` | Omettre pour désactiver ou fournir une politique HSTS |
| — | `NODE_ENV` | `development` | `production` active les journaux structurés filtrés |
| — | `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error` |

Fournir `security` remplace la politique issue de l’environnement. Déclarez les origines des clients web, y compris celle du site qui envoie un POST. Utilisez `getOrThrow` pour les valeurs obligatoires, `getNumber` ou `getBoolean` pour les valeurs typées. Le code appelant reste responsable de l’instance de configuration fournie.

## Autoriser un corps plus volumineux sur une route

Pour accepter 128 Kio sur `POST /imports`, passez `transport: { maxRequestBodyBytes: 131072 }` à l’application et `{ maxBodyBytes: 131072 }` en quatrième argument de `router.post`. Les autres routes gardent leur limite par défaut de 16 Kio. Si le plafond du serveur est inférieur, il s’applique aussi à ces routes.

Pour lire les données progressivement, définissez `transport.bufferRequestBody` sur `false` et consommez `ctx.streamBody()` dans le contrôleur. L’argument de `ctx.streamBody(8192)` réduit la limite de lecture à 8 Kio au maximum. Il ne peut jamais relever celle de la route.

## Limiter les requêtes

L’exemple autorise 100 requêtes par client sur 60 secondes. Les compteurs locaux appartiennent au processus. Pour les partager, implémentez `QuotaStore.consume(client, rule)` de façon atomique et passez la classe à `rateLimit.store`. Renvoyez zéro pour accepter ou un délai positif en millisecondes. Limitez `trustedProxies` aux IP des relais contrôlés. Protégez les sondes exemptées au niveau du frontal.

## Partager un compteur Redis

Définissez `REDIS_URL` pour une instance Redis de test isolée. Enregistrez cet exemple dans `books.ts` et ajoutez `await new BooksApi().listen();`. Lancez deux processus sur des ports différents avec la même base Redis. Depuis un seul client, envoyez un GET à `/health/live` sur chaque port. Un troisième appel dans la minute renvoie 429 avec `Retry-After` en secondes. Ce quota de démonstration inclut les sondes.

Le script incrémente le compteur et fixe son expiration en une seule opération Redis. Choisissez un préfixe distinct par application et par environnement. Redis doit autoriser le script et ses commandes. Si le stockage échoue pendant le contrôle, Stele renvoie 503. Testez le quota sur le réseau car `app.fetch()` ne passe pas par le transport.

```ts
import { RedisClient } from "bun";
import { Application, ConfigService, QuotaStore, type RateLimitRule } from "stele-core";

class SharedQuota extends QuotaStore {
  static readonly inject = [ConfigService] as const;
  private redis?: RedisClient;

  constructor(private readonly config: ConfigService) {
    super();
  }

  override async start() {
    this.redis = new RedisClient(this.config.getOrThrow("REDIS_URL"));
    await this.redis.connect();
  }

  override async stop() {
    this.redis?.close();
  }

  async consume(client: string, rule: RateLimitRule) {
    if (!this.redis) throw new Error("Quota store unavailable");
    const key = ["books", rule.limit, rule.windowMs, client].join(":");
    const result = await this.redis.send("EVAL", [
      `local count = redis.call('INCR', KEYS[1])
       if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
       if count <= tonumber(ARGV[2]) then return 0 end
       return math.max(1, redis.call('PTTL', KEYS[1]))`,
      "1", key, String(rule.windowMs), String(rule.limit),
    ]);
    if (typeof result !== "number" || result < 0) throw new Error("Invalid quota");
    return result;
  }
}

class BooksApi extends Application {
  constructor() {
    super({ rateLimit: { limit: 2, windowMs: 60_000, store: SharedQuota } });
  }
}
```
