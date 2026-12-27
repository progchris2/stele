---
title: "Services et injection"
description: "Partagez un service entre composants et libérez ses ressources proprement."
---

Un service hérite de `Service`. Dans la classe qui le consomme, déclarez son constructeur dans `static readonly inject`. Respectez le même ordre dans les paramètres du constructeur. Retrouvez la [recherche d’utilisateur complète](../examples/).

```ts
import { Controller, type HttpContext, HttpException, type Inject, RouteGroup, type Router, Service } from "stele-core";

export class Users extends Service {
  find(id: string) {
    if (id === "1") return { id: 1, name: "Ada Lovelace" };
    if (id === "2") return { id: 2, name: "Grace Hopper" };
    throw HttpException.notFound({ code: "USER_NOT_FOUND" });
  }
}

export class UserController extends Controller {
  static readonly inject = [Users] as const satisfies Inject<typeof UserController>;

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

Par défaut, une instance de chaque classe est partagée pendant ce démarrage. Un service peut en injecter un autre. Un cycle, un argument obligatoire manquant ou une dépendance inconnue empêchent le démarrage. Vérifiez vous-même l’ordre métier des paramètres.

## Ports et adaptateurs

Définissez le port et le cas d’utilisation dans un module sans import de Stele. Un test unitaire peut fournir directement l’adaptateur.

```ts
interface Directory {
  name(id: string): string;
}

class Greet {
  constructor(private readonly users: Directory, private readonly greeting: string) {}
  run(id: string) {
    return this.greeting + ", " + this.users.name(id);
  }
}

const greet = new Greet({ name: () => "Ada" }, "Bonjour");
if (greet.run("1") !== "Bonjour, Ada") throw new Error("Unexpected greeting");
```

**Aperçu de la prochaine version de Core.** L’exemple ci-dessus fonctionne avec Core 1.1.1. Les étapes suivantes nécessitent les nouvelles fonctions de `stele-core`, encore en préparation.

1. Dans le module qui assemble l’application, déclarez `const directory = new Token<Directory>("Directory")` et `const greeting = new Token<string>("greeting")`. Réutilisez chaque instance de token. Son nom apparaît dans les messages d’erreur.
2. Ajoutez `bind(directory, MemoryDirectory)`, `value(greeting, "Bonjour")` et `bind(Greet, Greet, [directory, greeting])` à `Application.providers`. Ici, `MemoryDirectory` implémente `Directory`. Les deux occurrences de `Greet` désignent la clé et son implémentation.
3. Déclarez `static readonly inject = [Greet] as const` sur le contrôleur et recevez `Greet` dans son constructeur.

Si un service existant implémente le port, remplacez la première déclaration par `factory(directory, store => store, [DirectoryService])`. Vous conservez ainsi les substitutions de services. Stele vérifie toutes les clés avant de construire les modules. L’inspection construit les singletons et leurs dépendances. Évitez les entrées et sorties à ce stade. Stele gère le cycle de vie des services créés par les providers. Les valeurs fournies avec `value` restent sous votre responsabilité entre les démarrages.

### Durées de vie dans la prochaine version de Core

Sur `bind` et `factory`, chaque sélection de durée de vie renvoie une nouvelle déclaration.

| Déclaration | Création du résultat |
| --- | --- |
| `.singleton()` par défaut | Une fois à la compilation de l’application, sauf si une dépendance exige la requête courante |
| `.request()` | À la première utilisation, puis partage dans la même requête |
| `.transient()` | À chaque injection, même deux fois dans un seul constructeur |

Pour choisir la salutation selon la requête, remplacez `value(greeting, "Bonjour")` par `factory(greeting, ctx => ctx.headers.get("Accept-Language") === "en" ? "Hello" : "Bonjour", [HttpContext]).request()`. Stele injecte le même contexte que dans l’action. Le cas d’utilisation `Greet` et son contrôleur deviennent automatiquement propres à chaque requête.

Cette propagation traverse aussi les services, les middlewares, les gardes et les dépendances transitoires. Une dépendance transitoire seule conserve la durée de vie de son consommateur. Un singleton garde donc l’instance transitoire reçue au démarrage.

Stele résout chaque composant juste avant son exécution. Le contrôleur peut lire les données qu’une garde a placées dans `ctx.state`. Si la garde refuse l’accès, Stele ne construit pas le contrôleur. Une factory observe l’état à sa première résolution. Les modules, groupes de routes, validateurs de schémas, sondes et services de quotas doivent fonctionner dès le démarrage sans requête.

Stele démarre les services dans l’ordre des dépendances et les arrête dans l’ordre inverse, y compris en cas d’erreur. Pour une réponse en streaming, déclarez les tâches de production avec `ctx.track(response, producer)` avant de renvoyer la réponse. Stele attend leur fin avant de libérer les ressources. Sans travail déclaré, le nettoyage commence à la fin de l’action et des middlewares.

## Gestion des ressources

Ouvrez les connexions dans `override async start()`. Fermez-les dans `override async stop()`, même après un démarrage partiel. L’inspection exécute aussi les constructeurs. Évitez les accès réseau et disque à ce stade.

## Vérifier l’ordre des services injectés

Dans Core 1.1.1, `bun run typecheck` vérifie les dépendances lors de l’enregistrement d’une route. En mode strict, TypeScript compare les listes d’injection aux constructeurs du contrôleur, des services imbriqués, des gardes, des middlewares et des validateurs de la route. Un argument obligatoire absent, une entrée de trop ou un type incompatible provoquent une erreur de compilation.

Dans `UserController` ci-dessus, `satisfies Inject<typeof UserController>` contrôle aussi la déclaration elle-même. Ce contrôle fonctionne même pour une classe utilisée hors des routes. Gardez `as const` pour conserver le type de chaque position et placez les services dans l’ordre du constructeur.

Bun efface les types des paramètres à l’exécution. TypeScript considère aussi deux services de structure identique comme interchangeables. Donnez-leur chacun un champ privé distinct si cette substitution est indésirable. Évitez `any` et les annotations prématurées en `Component<T>`. Le démarrage contrôle toujours les classes de services, les cases manquantes et les cycles.

## Remplacer une dépendance dans un test

Héritez du service initial, redéfinissez sa méthode et transmettez `new ServiceOverride(Users, FakeUsers)` dans `overrides`. Les deux classes désignent alors le même remplacement. Une cible accepte une seule substitution. Voir les [tests](../testing/) pour un exemple complet.

## Pièges au démarrage

Si vous retirez `Users` de la liste des dépendances du contrôleur ci-dessus, son constructeur attend toujours un argument. TypeScript signale l’erreur. Si vous lancez directement Bun sans vérifier les types, le démarrage échoue avec `UserController: declare constructor dependencies in static inject`. Un démarrage réussi ne garantit pas que le bon service a été fourni. Exercez une requête qui l’utilise. Conservez les données de l’utilisateur dans `ctx.state` car les requêtes simultanées partagent le même contrôleur.
