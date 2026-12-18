---
title: "Services et injection"
description: "Partagez un service entre composants et libérez ses ressources proprement."
---

Un service hérite de `Service`. Dans la classe qui le consomme, déclarez son constructeur dans `static readonly inject`. Respectez le même ordre dans les paramètres du constructeur. Retrouvez la [recherche d’utilisateur complète](../examples/).

```ts
import { Controller, type HttpContext, HttpException, RouteGroup, type Router, Service } from "stele-core";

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

## Vérifier l’ordre des services injectés

**Version publiée 1.0.1.** Si le constructeur attend une horloge puis un annuaire, inverser deux services valides peut passer la compilation et le démarrage. Le premier appel à une méthode absente peut renvoyer 500. Exercez l’action dans [un test en mémoire](../testing/).

**Version 1.1.0 candidate.** Lancez `tsc --noEmit` en mode strict. Avec des classes concrètes et `as const`, l’enregistrement de la route vérifie le contrôleur et ses dépendances déclarées, y compris les services imbriqués, les gardes, les middlewares et le validateur associés à la route. Un argument obligatoire absent, une entrée de trop dans le tuple ou un type incompatible provoquent une erreur de compilation. Pour plusieurs dépendances, conservez l’ordre dans le type avec `as const`.

Pour contrôler une déclaration même en dehors d’une route, importez `type Inject` depuis `stele-core` et écrivez `static readonly inject = [Clock, Directory] as const satisfies Inject<typeof Accounts>;` dans la classe `Accounts`. Cette syntaxe exige la version candidate. Respectez l’ordre du constructeur.

Bun efface les types des paramètres à l’exécution. TypeScript considère aussi deux services de structure identique comme interchangeables. Donnez-leur chacun un champ privé distinct si cette substitution est indésirable. Évitez `any` et les annotations prématurées en `Component<T>`. Le démarrage contrôle toujours les classes de services, les cases manquantes et les cycles.

## Remplacer une dépendance dans un test

Héritez du service initial, redéfinissez sa méthode et transmettez `new ServiceOverride(Users, FakeUsers)` dans `overrides`. Les deux classes désignent alors le même remplacement. Une cible accepte une seule substitution. Voir les [tests](../testing/) pour un exemple complet.

## Pièges au démarrage

Si vous retirez `Users` de la liste des dépendances du contrôleur ci-dessus, son constructeur attend toujours un argument. Le démarrage de l’application qui enregistre cette route échoue avec `UserController: declare constructor dependencies in static inject`. Un démarrage réussi ne garantit pas que le bon service a été fourni. Exercez une requête qui l’utilise. Conservez les données de l’utilisateur dans `ctx.state` car les requêtes simultanées partagent le même contrôleur.
