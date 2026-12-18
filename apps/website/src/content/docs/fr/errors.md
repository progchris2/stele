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

Le serveur renvoie `application/problem+json`. Lisez le statut HTTP puis utilisez `code` pour choisir une action. Communiquez `requestId` au support pour retrouver la requête. Évitez de prendre une décision sur un titre traduit.

| Statut | Action habituelle |
| --- | --- |
| 400 ou 415 | Corriger les données ou le type du corps JSON |
| 403 | Vérifier l’origine et les règles d’accès |
| 404 | Vérifier le chemin et l’identifiant |
| 409 | Résoudre le conflit avant de recommencer |
| 429 | Respecter le délai de reprise |
| 500 ou 503 | Corréler les journaux et examiner la disponibilité avant de réessayer |

## Reproduire une erreur

Dans le [playground](/fr/playground/), choisissez **Utilisateur**, saisissez `42` et observez `USER_NOT_FOUND`. Passez à `1` pour réussir. Une exception inattendue produit un 500 générique. Écartez les traces de pile, secrets et erreurs brutes de base de données des messages publics et des journaux.
