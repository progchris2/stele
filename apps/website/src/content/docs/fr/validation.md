---
title: "Validation des entrées"
description: "Vérifiez et transformez les données avec une classe et Standard Schema V1."
---

Installez `bun add zod@4.6.7` pour tester cet exemple. Le validateur déclare un corps JSON. TypeScript déduit le type du résultat transformé grâce au second paramètre de `HttpContext`.

```ts
import { Controller, type HttpContext, RouteGroup, type Router, Validator } from "stele-core";
import { z } from "zod";

export class MessageInput extends Validator {
  override readonly bodyRequired = true;
  readonly schemas = {
    body: z.strictObject({ text: z.string().trim().min(3).max(120) }),
  };
}

export class MessageController extends Controller {
  preview(ctx: HttpContext<"/messages", MessageInput>) {
    const { text } = ctx.validated.body;
    return { text, length: text.length };
  }
}

export class MessageRoutes extends RouteGroup {
  override readonly prefix = "/api";

  register(router: Router) {
    router.post("/messages", MessageController, "preview", {
      validator: MessageInput,
      docs: {
        summary: "Preview a message without storing it",
        responses: { 200: "Trimmed message", 400: "Invalid input", 415: "Expected JSON" },
      },
    });
  }
}
```

## Essayer les deux cas

Dans l’[exemple complet](../examples/), comparez `"  Hello  "` et `"Hi"`. Le premier appel renvoie `{"text":"Hello","length":5}` après suppression des espaces. Le second échoue avant l’exécution du contrôleur.

## Choisir les données à valider

Déclarez au moins une des entrées `body`, `params`, `query` ou `headers` dans `schemas`. Chacune accepte un schéma Standard Schema V1. Seule `body` lit le flux de la requête. Récupérez les résultats dans `ctx.validated` pour éviter de lire deux fois le même corps.

## Cas d’erreur

| Entrée | Statut HTTP |
| --- | --- |
| Corps absent avec `bodyRequired` à true | 400 |
| JSON mal formé ou schéma refusé | 400 |
| Requête au-delà de la taille autorisée | 413 |
| Corps non vide avec un type de contenu non pris en charge | 415 |

Sans `bodyRequired`, le schéma décide du traitement de l’absence de corps. La valeur JSON `null` est toujours soumise au schéma. L’obligation du corps apparaît aussi dans le [contrat OpenAPI](../openapi/).

## Lire une réponse 400

Une fois `MessageRoutes` enregistré, envoyez `{"text":"Hi"}` à `POST /api/messages` avec `Content-Type: application/json` et `X-Request-ID: demo-400`. La chaîne compte moins de trois caractères. Le contrôleur ne s’exécute pas. Stele renvoie le statut HTTP 400 avec `application/problem+json`. Sans cet en-tête de corrélation, Stele génère un identifiant. Utilisez le champ stable `code` pour traiter l’erreur.

```json
{
  "type": "about:blank",
  "title": "Bad Request",
  "status": 400,
  "detail": "Request validation failed.",
  "instance": "/api/messages",
  "code": "VALIDATION_ERROR",
  "requestId": "demo-400"
}
```
