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

## Variables d’environnement

| Nom | Fonctionnement |
| --- | --- |
| `HOST`, `PORT` | Adresse et port d’écoute. `listen(0)` choisit un port libre |
| `MAX_REQUEST_BODY_BYTES` | Entier de 1 à 16 384 octets |
| `CORS_ALLOWED_ORIGINS` | Origines explicites du navigateur avec protocole et port |
| `CORS_ALLOW_CREDENTIALS` | N’autoriser les identifiants que pour des origines connues |
| `METRICS_PORT` | 0 désactive l’écoute dédiée. Un port positif active l’écoute locale |
| `NODE_ENV` | `production` sélectionne les journaux structurés filtrés |

Fournir `security` remplace la politique issue de l’environnement. Déclarez les origines des clients web, y compris celle du site qui envoie un POST. Utilisez `getOrThrow` pour les valeurs obligatoires, `getNumber` ou `getBoolean` pour les valeurs typées. Le code appelant reste responsable de l’instance de configuration fournie.

## Limiter les requêtes

L’exemple autorise 100 requêtes par client sur 60 secondes. Les compteurs locaux appartiennent au processus. Pour les partager, implémentez `QuotaStore.consume(client, rule)` de façon atomique et passez la classe à `rateLimit.store`. Renvoyez zéro pour accepter ou un délai positif en millisecondes. Limitez `trustedProxies` aux IP des relais contrôlés. Protégez les sondes exemptées au niveau du frontal.
