---
title: Pourquoi Stele ?
description: Choisissez un framework pour une API Bun et retrouvez les notions de NestJS et de Hono dans les contrôleurs, gardes, middlewares et tests de Stele.
---

Stele convient aux équipes qui souhaitent organiser tous les modules de leur API Bun de la même façon. Une route désigne la méthode d’un contrôleur, le constructeur déclare ses services et le contexte transporte les données validées. Vous pouvez suivre ce parcours jusqu’au test sans interpréter de décorateurs.

Si vous devez aussi déployer sur une plateforme edge, regardez un framework fondé sur les standards du Web comme [Hono](https://hono.dev/docs/). Si votre application repose déjà sur les modules, les décorateurs ou les intercepteurs RxJS de NestJS, évaluez le coût de leur réécriture. Stele cible Bun et impose des composants sous forme de classes.

## Suivre une requête

Pour [POST /users](../examples/#registration), la route déclare la garde et le validateur. Un middleware encadre la requête. La garde vérifie que les inscriptions sont ouvertes avant la validation. Seule une adresse valide parvient au contrôleur. Un service repère les doublons et le contrôleur renvoie 201. Deux tests en mémoire couvrent le succès et trois cas de refus.

## Si vous venez de NestJS

| Besoin | NestJS | Stele |
| --- | --- | --- |
| Déclarer une route | [Décorateurs du contrôleur](https://docs.nestjs.com/controllers) | Un [RouteGroup](../routing/) associe le chemin à une classe de contrôleur et à un nom de méthode. |
| Fournir un service | [Providers](https://docs.nestjs.com/providers) | Un [Service](../services/) est résolu via la liste statique `inject` et partagé pendant l’exécution de l’application. |
| Regrouper une fonctionnalité | [Modules](https://docs.nestjs.com/modules) | Un [Module](../architecture/) déclare ses groupes de routes et ses services. |
| Autoriser l’accès | [Guards](https://docs.nestjs.com/guards) | Une [Guard](../middleware/) implémente `allows`. Un refus produit une réponse 403. |
| Valider ou transformer une entrée | [Pipes](https://docs.nestjs.com/pipes) | Un [Validator](../validation/) déclare les entrées avec Standard Schema. Le résultat est disponible dans `ctx.validated`. |
| Encadrer une action | [Interceptors](https://docs.nestjs.com/interceptors) | Un [Middleware](../middleware/) attend `next.run()` une seule fois et renvoie une Response. |
| Remplacer un service | [Outils de test](https://docs.nestjs.com/fundamentals/testing) | Utilisez [ServiceOverride](../testing/) avec une sous-classe. |

Ces correspondances portent sur les responsabilités. Le middleware de Stele traite une réponse HTTP sans interface de flux RxJS. Une garde s’exécute avant le validateur et ne peut donc pas exploiter le corps validé.

## Si vous venez de Hono

Avec [Hono sur Bun](https://hono.dev/docs/getting-started/bun), une route peut recevoir une fonction directement. Hono propose aussi des [middlewares](https://hono.dev/docs/concepts/middleware) et des [outils de validation](https://hono.dev/docs/guides/validation). Stele exige des méthodes nommées sur des classes. Ces déclarations supplémentaires rendent les dépendances visibles au même endroit dans chaque module. Pour une petite route que vous souhaitez écrire en une fonction, Hono est plus simple.

## Que vérifie TypeScript ?

Le chemin typé détermine les noms de paramètres disponibles dans le contexte. En 1.0.1, vérifiez l’ordre des services injectés par un test. La [version 1.1.0 candidate](../services/) contrôle les listes d’injection dont TypeScript connaît les positions. Exécutez aussi les tests, surtout quand deux services ont la même structure.

Consultez le [comparatif local et ses limites](../benchmarks/) avant de choisir sur le seul critère du débit.
