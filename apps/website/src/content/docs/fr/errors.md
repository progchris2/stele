---
title: "Erreurs HTTP"
description: "Renvoyez un code stable et retrouvez une erreur grâce à l’identifiant de requête."
---

Levez une `HttpException` pour une erreur que le client sait traiter. Choisissez un code stable et des messages publics. Ce contrôleur signale un livre introuvable.

```ts
import { Controller, HttpException } from "stele-core";

export class Books extends Controller {
  missing() {
    throw new HttpException({
      status: 404,
      code: "BOOK_NOT_FOUND",
      title: "Book not found",
      detail: "No book matches this identifier.",
    });
  }
}
```

## Traiter une réponse d’erreur

Par défaut, le serveur renvoie `application/problem+json`. Lisez le statut HTTP puis utilisez `code` pour choisir une action. Communiquez `requestId` au support pour retrouver la requête. Évitez de prendre une décision sur un titre traduit.

| Statut | Action habituelle |
| --- | --- |
| 400 ou 415 | Corriger les données ou le type du corps JSON |
| 403 | Vérifier l’origine et les règles d’accès |
| 404 | Vérifier le chemin et l’identifiant |
| 409 | Résoudre le conflit avant de recommencer |
| 413 | Réduire la taille du corps ou vérifier les [limites du serveur et de la route](../configuration/) |
| 429 | Respecter le délai de reprise |
| 500 ou 503 | Corréler les journaux et examiner la disponibilité avant de réessayer |

## Reproduire une erreur

Dans l’[exemple de recherche](../examples/), remplacez `/api/users/2` par `/api/users/42` pour obtenir le code `USER_NOT_FOUND`. Une exception inattendue produit un 500 générique. Écartez les traces de pile, secrets et erreurs brutes de base de données des messages publics et des journaux.

Dans les options de l’application, utilisez `formatError(problem, headers)` pour personnaliser la réponse. Conservez le statut et les en-têtes utiles aux clients. Pour diagnostiquer une exception inattendue, `onError(error, requestId)` reçoit l’erreur d’origine. Ce rappel ne s’exécute pas pour une `HttpException` et une défaillance du rappel laisse la réponse 500 intacte.
