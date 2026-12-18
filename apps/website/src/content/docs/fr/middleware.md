---
title: "Middlewares et gardes"
description: "Encadrez une requête, ajoutez des en-têtes et refusez un accès avant l’action."
---

Un `Middleware` intervient autour de l’action. Une `Guard` autorise ou refuse son exécution. Cet exercice exige une préférence JSON explicite. Un en-tête fourni par le client ne prouve aucune identité.

```ts
import { Controller, Guard, HttpContext, Middleware, Next, RouteGroup, Router } from "stele-core";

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
