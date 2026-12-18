---
title: "Services et injection"
description: "Partagez un service entre composants et libérez ses ressources proprement."
---

Un service hérite de `Service`. Dans la classe qui le consomme, déclarez son constructeur dans `static readonly inject`. Respectez le même ordre dans les paramètres du constructeur. Ce code réalise la recherche d’utilisateur du [playground](/fr/playground/).

```ts
import { Controller, HttpContext, HttpException, RouteGroup, Router, Service } from "stele-core";

export class Users extends Service {
  find(id: string) {
    if (id === "1") return { id: 1, name: "Ada Lovelace" };
    if (id === "2") return { id: 2, name: "Grace Hopper" };
    throw HttpException.notFound({ code: "USER_NOT_FOUND" });
  }
}

export class UserController extends Controller {
  static readonly inject = [Users] as const;

  constructor(private readonly users: Users) {
    super();
  }

  show(ctx: HttpContext<"/:id">) {
    return this.users.find(ctx.params.id);
  }
}

export class UserRoutes extends RouteGroup {
  override readonly prefix = "/api/users";

  register(router: Router) {
    router.get("/:id", UserController, "show", {
      docs: { summary: "Look up a user", responses: { 200: "User", 404: "Unknown user" } },
    });
  }
}
```

## Résolution des dépendances

Ajoutez `UserRoutes` aux `groups` d’un module ou de l’application. Stele construit le contrôleur et résout `Users` en compilant la route. Les dépendances injectées se déclarent sans accès direct au conteneur. Ajoutez une classe à `services` pour la démarrer même si aucun composant ne l’injecte.

Une instance de chaque classe est partagée pendant ce démarrage. Un service peut en injecter un autre. Un cycle, un argument obligatoire manquant ou une dépendance qui n’est pas un service empêchent le démarrage. Vérifiez vous-même l’ordre métier des paramètres.

## Gestion des ressources

Ouvrez les connexions dans `override async start()`. Fermez-les dans `override async stop()`, même après un démarrage partiel. L’inspection exécute aussi les constructeurs. Évitez les accès réseau et disque à ce stade.

## Remplacer une dépendance dans un test

Héritez du service initial, redéfinissez sa méthode et transmettez `new ServiceOverride(Users, FakeUsers)` dans `overrides`. Les deux classes désignent alors le même remplacement. Une cible accepte une seule substitution. Voir les [tests](/fr/testing/) pour un exemple complet.
