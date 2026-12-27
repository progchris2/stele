---
title: "Routes et OpenAPI"
description: "Inspectez votre application et exportez un document OpenAPI 3.1.1 sans ouvrir de port."
---

Exécutez ces commandes dans un projet généré. La première liste les routes enregistrées. La seconde écrit le contrat dans un fichier JSON.

```bash
bun run routes
bun run openapi > openapi.json
```

## Décrire une opération

Ajoutez `docs` au quatrième argument de la route. Chaque réponse associe une description à un statut. Pour choisir le titre et la version du document, utilisez `inspect()` comme dans cet exemple.

Ajoutez Zod avec `bun add zod@4.6.7` pour cet exemple. `docs.responseSchema` décrit le corps JSON renvoyé. La déclaration sert à la documentation et ne valide pas les réponses à l’exécution.

```ts
import { Application, Controller, RouteGroup, type Router } from "stele-core";
import { z } from "zod";

class Books extends Controller {
  list() { return []; }
}
class Routes extends RouteGroup {
  register(router: Router) {
    router.get("/books", Books, "list", {
      docs: {
        summary: "List books", tags: ["Library"], responses: { 200: "Book list" },
        responseSchema: z.array(z.object({ title: z.string() })),
      },
    });
  }
}
class Library extends Application {
  override readonly groups = [Routes];
}

const catalog = await new Library().inspect();
console.log(JSON.stringify(catalog.openApi({ title: "Library", version: "1.0.0" })));
```

## Lire le contrat

- Consultez `catalog.routes` pour les contrôleurs, actions, gardes, middlewares et champs validés. Sur une application arrêtée, l’inspection instancie les composants sans démarrer les ressources.
- Un convertisseur d’entrée Standard JSON Schema peut produire des schémas intégrés pour la cible `draft-2020-12`. Résolvez `$ref` et `$dynamicRef` en amont. Sans convertisseur, repérez `x-stele-validation`.
- Les chemins facultatifs se développent en 32 variantes au maximum. Un joker crée une variante vide et une autre avec `x-stele-wildcard`. Les ambiguïtés sont refusées.
- Passez `{ securitySchemes }` en deuxième argument de `catalog.openApi`. Chaque clé doit correspondre au nom d’une classe de garde. Si vous documentez une garde sur une route, documentez toutes ses gardes. Le contrat exige alors toutes les protections ensemble.

## Servir le document

Téléchargez le [contrat des exemples](../../api/openapi.json). Ce fichier JSON est produit à partir des trois groupes de routes lors de la construction du site. Les chemins décrivent les opérations à exécuter en local.

Stele expose le contrat uniquement si vous déclarez une route. Ici, un service prépare le document une fois au démarrage. La seconde instance possède les mêmes routes statiques. L’inspection n’appelle pas les méthodes de démarrage, ce qui évite la récursion et l’ouverture d’un autre serveur. Utilisez la même configuration de routes pour l’inspection et le serveur. Ajoutez une garde si le contrat est privé.

Le test appelle `GET /openapi.json` en mémoire. Pour lancer un serveur, remplacez le test après la construction de l’application par `await app.listen();`.

```ts
import { Application, Controller, InMemoryLoggerAdapter, RouteGroup,
  type Router, Service } from "stele-core";

class Contract extends Service {
  private document?: object;

  override async start() {
    const catalog = await new Api().inspect();
    this.document = catalog.openApi({ title: "Books", version: "1.0.0" });
  }

  read() {
    if (!this.document) throw new Error("Missing contract");
    return this.document;
  }
}

class Library extends Controller {
  static readonly inject = [Contract] as const;
  constructor(private readonly contract: Contract) { super(); }
  books() { return []; }
  specification() { return this.contract.read(); }
}

class LibraryRoutes extends RouteGroup {
  register(router: Router) {
    router.get("/books", Library, "books");
    router.get("/openapi.json", Library, "specification");
  }
}

class Api extends Application {
  override readonly groups = [LibraryRoutes];
}

const app = new Api({ logger: new InMemoryLoggerAdapter() });
await app.start();
try {
  const res = await app.fetch(new Request("http://local/openapi.json"));
  const doc = await res.json() as { openapi: string; paths: Record<string, unknown> };
  if (res.status !== 200 || doc.openapi !== "3.1.1" || !doc.paths["/books"])
    throw new Error("Unexpected contract");
} finally {
  await app.stop();
}
```
