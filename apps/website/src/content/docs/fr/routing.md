---
title: "Routes et contexte HTTP"
description: "Déclarez des chemins typés, lisez la requête et contrôlez les réponses."
---

Regroupez le chemin commun dans un préfixe. Recopiez le chemin donné à `router.get` dans `HttpContext` pour que TypeScript connaisse le nom des paramètres.

```ts
import { Application, Controller, HttpContext, RouteGroup, Router } from "stele-core";

class Chapters extends Controller {
  read(ctx: HttpContext<"/:id/:tab?">) {
    return { book: ctx.params.id, tab: ctx.params.tab ?? "summary",
      tags: ctx.query.getAll("tag") };
  }
}

class Books extends RouteGroup {
  override readonly prefix = "/books";
  register(router: Router) {
    router.get("/:id/:tab?", Chapters, "read");
  }
}

class Library extends Application {
  override readonly groups = [Books];
}

console.log((await new Library().inspect()).routes);
```

## Choisir un chemin

| Motif | Exemple | Valeur |
| --- | --- | --- |
| `/:id` | `/7` | `ctx.params.id` est une chaîne |
| `/:id/:tab?` | `/7` | `ctx.params.tab` peut valoir undefined |
| `/files/*rest` | `/files/a/b` | `ctx.params.rest` capture le reste du chemin |

Les paramètres restent encodés dans l’URL. Décodez-les une fois, traitez les erreurs d’encodage et validez les valeurs. Un joker termine le chemin. Utilisez des noms uniques et au maximum 128 segments, sans segments de navigation. Deux chemins qui diffèrent seulement par le nom d’un paramètre entrent en conflit.

## Lire la requête

- `ctx.query` est un `URLSearchParams`. Utilisez `getAll` pour une clé répétée.
- `ctx.request` est la requête Web. Accédez directement à `ctx.headers`, `ctx.method`, `ctx.pathname` et `ctx.requestId`. Un [validateur](/fr/validation/) de corps consomme déjà le flux JSON.
- `ctx.signal` signale l’annulation du client et `ctx.draining` le début de l’arrêt. Pour une réponse en flux, déclarez le producteur avec `ctx.track(response, producer)` et arrêtez-le au premier signal.

## Choisir une réponse

Utilisez `get`, `post`, `put`, `patch`, `delete`, `head` ou `options`. Une route GET peut traiter HEAD sans corps. Une action renvoie un objet, une chaîne, une réponse Web ou une promesse. `undefined` produit un statut 204. Pour une création, utilisez `Response.json(data, { status: 201 })`.
