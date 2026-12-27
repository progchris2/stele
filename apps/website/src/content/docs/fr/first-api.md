---
title: "Votre première API"
description: "Écrivez et lancez une route GET complète dans un seul fichier TypeScript."
---

Dans un projet Bun qui contient `stele-core@1.1.1`, créez `books.ts` à côté de `package.json`. Cet exemple recherche un livre par son identifiant et renvoie une réponse JSON.

```ts
import { Application, Controller, type HttpContext, HttpException, RouteGroup, type Router } from "stele-core";

class BookController extends Controller {
  show(ctx: HttpContext<"/:id">) {
    const { id } = ctx.params;
    if (id !== "7") {
      throw HttpException.notFound({ code: "BOOK_NOT_FOUND" });
    }
    return { id, title: "The Odyssey" };
  }
}

class BookRoutes extends RouteGroup {
  override readonly prefix = "/books";

  register(router: Router) {
    router.get("/:id", BookController, "show");
  }
}

class Library extends Application {
  override readonly groups = [BookRoutes];
}

const app = new Library();
await app.listen();
```

## Démarrer le serveur

Libérez le port 4444. Lancez `bun books.ts`, puis exécutez ces commandes dans un autre terminal.

```bash
curl -i http://127.0.0.1:4444/books/7
curl -i http://127.0.0.1:4444/books/99
```

Le premier appel renvoie `{"id":"7","title":"The Odyssey"}`. Le second produit un 404 avec le code `BOOK_NOT_FOUND`. Stele sérialise les objets en JSON. Pour personnaliser les en-têtes ou le statut, renvoyez une `Response` Web.

## Suivre la requête

1. `Library` enregistre le groupe de routes au démarrage.
2. `BookRoutes` ajoute le préfixe à `/:id`. Le type du contexte du contrôleur reprend le chemin local.
3. Stele appelle `BookController.show` sur une instance partagée. TypeScript vérifie le nom de la méthode.
4. `HttpException` transforme une erreur attendue en réponse HTTP structurée.

## Pour aller plus loin

Ajoutez une action qui liste les livres sur `/` dans le même groupe. Déplacez ensuite la recherche dans un [service](../services/) et couvrez les deux réponses par un [test en mémoire](../testing/). Pour un serveur permanent, conservez la gestion des signaux du point d’entrée généré par le CLI.

## Extraire un cas d’utilisation

Déplacez la recherche du livre dans un cas d’utilisation quand un autre point d’entrée en a besoin. Gardez la réponse 404 dans l’adaptateur HTTP. L’[exemple de tâche](../patterns/) illustre cette séparation.
