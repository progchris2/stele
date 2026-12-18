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

```ts
import { Application, Controller, RouteGroup, Router } from "stele-core";

class Books extends Controller {
  list() { return []; }
}
class Routes extends RouteGroup {
  register(router: Router) {
    router.get("/books", Books, "list", {
      docs: { summary: "List books", tags: ["Library"], responses: { 200: "Book list" } },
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
- Si vos clients en ont besoin, documentez séparément les schémas de réponse et les exigences d’authentification. Stele ne les déduit pas du code.

## Servir le document

Chaque application décide comment publier son contrat. Le [contrat du playground](/api/openapi.json) décrit les trois démonstrations. Le [service dédié](https://github.com/progchris2/stele/blob/develop/apps/playground/src/application.ts) le construit une seule fois au démarrage.
