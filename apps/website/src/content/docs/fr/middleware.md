---
title: "Middlewares et gardes"
description: "Encadrez une requête, ajoutez des en-têtes et refusez un accès avant l’action."
---

Un `Middleware` intervient autour de l’action. Une `Guard` autorise ou refuse son exécution. Cet exercice exige une préférence JSON explicite. Un en-tête fourni par le client ne prouve aucune identité.

```ts
import { Controller, Guard, type HttpContext, Middleware, type Next, RouteGroup, type Router } from "stele-core";

class RequireJson extends Guard {
  allows(ctx: HttpContext) {
    return ctx.headers.get("accept") === "application/json";
  }
}

class Correlation extends Middleware {
  async handle(ctx: HttpContext, next: Next) {
    const response = await next.run();
    response.headers.set("x-correlation-id", ctx.requestId);
    return response;
  }
}

class Status extends Controller {
  read() { return { online: true }; }
}

export class StatusRoutes extends RouteGroup {
  register(router: Router) {
    router.get("/status", Status, "read", {
      middleware: [Correlation], guards: [RequireJson],
    });
  }
}
```

## Ordre de traitement

1. Les middlewares entrent au niveau application, module, groupe puis route.
2. Les gardes suivent le même ordre. Un retour `false` produit un statut 403.
3. Stele valide les entrées puis appelle l’action.
4. Quand `next.run()` se résout, les middlewares reprennent en ordre inverse.

Appelez `next.run()` une seule fois ou renvoyez directement une réponse. Une valeur en cache peut ainsi éviter la suite du traitement. Si les en-têtes sont immuables, copiez la réponse avant de les modifier.

## Portée

Déplacez une liste dans la propriété `middleware` ou `guards` du module pour couvrir toute la fonctionnalité. Une garde précède la validation et ne peut donc pas dépendre du corps validé. Gardez les décisions d’autorisation côté serveur. Les routes de santé intégrées échappent à la chaîne métier.

## Traiter les erreurs

Un deuxième `next.run()` lève l’erreur `next.run() is only allowed once during handle()`. L’action ne se répète pas. Un middleware englobant peut intercepter une exception. Si elle sort de la chaîne, une `HttpException` conserve son statut et ses détails publics. Toute autre erreur, y compris un double appel non intercepté, produit une réponse 500 générique. Stele n’annule pas les effets d’une action déjà terminée.

## Distinguer 401 et 403

Ce test en mémoire utilise deux identités fictives. Si les identifiants sont absents ou inconnus, `HttpException.unauthorized()` renvoie 401 avec le défi Bearer par défaut. Un retour `false` refuse l’accès à l’invité identifié avec le statut 403. Seul le lecteur atteint le contrôleur. Remplacez les jetons de test par un service injecté de vérification des identifiants avant le déploiement.

```ts
import { Application, Controller, Guard, type HttpContext, HttpException,
  InMemoryLoggerAdapter, RouteGroup, type Router } from "stele-core";

// Test identities only. In production, use a service that verifies credentials.
class CanRead extends Guard {
  allows(ctx: HttpContext) {
    const auth = ctx.headers.get("authorization");
    if (auth === "Bearer demo-reader") return true;
    if (auth === "Bearer demo-guest") return false;
    throw HttpException.unauthorized();
  }
}

class Reports extends Controller {
  list() { return { reports: [] }; }
}

class ReportRoutes extends RouteGroup {
  register(router: Router) {
    router.get("/reports", Reports, "list", { guards: [CanRead] });
  }
}

class Api extends Application {
  override readonly groups = [ReportRoutes];
}

const app = new Api({ logger: new InMemoryLoggerAdapter("error") });
await app.start();
try {
  for (const [token, expected] of [["", 401], ["demo-guest", 403], ["demo-reader", 200]] as const) {
    const headers = new Headers();
    if (token) headers.set("Authorization", "Bearer " + token);
    const res = await app.fetch(new Request("http://local/reports", { headers }));
    if (res.status !== expected) throw new Error("Unexpected status");
    if (expected === 401 && res.headers.get("WWW-Authenticate") !== "Bearer")
      throw new Error("Missing challenge");
  }
} finally {
  await app.stop();
}
```
