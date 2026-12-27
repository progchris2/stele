---
title: "Architecture de l’application"
description: "Organisez une application en POO stricte et identifiez les objets partagés."
---

Une application Stele assemble des **classes** à chaque démarrage. Déclarez une classe dans les listes de composants et le nom d’une méthode pour chaque action. Évitez les fonctions de rappel, les propriétés fléchées et les instances dans ces listes.

## Délimiter les responsabilités

| Classe | Responsabilité dans une librairie |
| --- | --- |
| `Application` | Composer les modules, configurer le transport et gérer le processus |
| `Module` | Regrouper une fonctionnalité comme le catalogue |
| `RouteGroup` | Fixer un préfixe, déclarer les routes et leurs règles d’accès |
| `Controller` | Traduire la requête en opération métier |
| `Service` | Porter les règles métier, les ressources ou les clients partagés |

Une petite application peut déclarer directement ses `groups`. Un module permet ensuite de déplacer toute une fonctionnalité avec ses règles d’accès.

```ts
import { Application, Controller, Module, RouteGroup, type Router } from "stele-core";

class CatalogueController extends Controller {
  list() {
    return [{ id: "7", title: "The Odyssey" }];
  }
}

class CatalogueRoutes extends RouteGroup {
  override readonly prefix = "/books";
  register(router: Router) {
    router.get("/", CatalogueController, "list");
  }
}

class Catalogue extends Module {
  override readonly groups = [CatalogueRoutes];
}

class Bookshop extends Application {
  override readonly modules = [Catalogue];
}

console.log((await new Bookshop().inspect()).routes);
```

## Durée de vie d’une requête

Les middlewares entrent dans l’ordre application, module, groupe puis route. Les gardes, la validation et le contrôleur suivent. La réponse remonte les middlewares en attente. Le [contexte HTTP](../routing/) transporte les paramètres et l’état de la requête.

Une même instance de contrôleur ou de service peut traiter plusieurs appels simultanés. Gardez l’utilisateur courant dans une variable locale ou dans `ctx.state`. Ouvrez les ressources dans `Service.start()` car l’inspection instancie aussi les composants.

## Fin de l’enregistrement

Le routeur se ferme à la fin de `register`. Une action invalide, deux routes en conflit ou un cycle de dépendances font échouer le démarrage. Dans un projet généré, `bun run routes` permet de vérifier les routes avant d’ouvrir un port.

## Architecture hexagonale

Définissez l’opération et ses ports en TypeScript. Placez les adaptateurs HTTP, SQL et documentaires à la périphérie du module. L’[exemple de tâche](../patterns/) relie le DTO d’entrée à la réponse HTTP. Le [modèle hexagonal](../cli/) génère une application qui suit cette organisation.
