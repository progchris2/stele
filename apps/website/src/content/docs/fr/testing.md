---
title: "Tester une API"
description: "Exercez les routes en mémoire et remplacez une dépendance par une classe de test."
---

Enregistrez le fichier `clock.test.ts` puis lancez `bun test clock.test.ts`. Une horloge fixe rend le résultat indépendant de l’heure de la machine.

```ts
import { expect, test } from "bun:test";
import { Application, Controller, RouteGroup, type Router, Service, ServiceOverride } from "stele-core";

class Clock extends Service {
  now() { return Date.now(); }
}
class FixedClock extends Clock {
  override now() { return 42; }
}
class TimeController extends Controller {
  static readonly inject = [Clock] as const;
  constructor(private readonly clock: Clock) { super(); }
  read() { return { now: this.clock.now() }; }
}
class TimeRoutes extends RouteGroup {
  register(router: Router) {
    router.get("/time", TimeController, "read");
  }
}
class Api extends Application {
  override readonly groups = [TimeRoutes];
}

test("GET /time", async () => {
  const app = new Api({ overrides: [new ServiceOverride(Clock, FixedClock)] });
  await app.start();
  try {
    const response = await app.fetch(new Request("http://local/time"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ now: 42 });
  } finally {
    await app.stop();
  }
});
```

## Choisir le niveau du test

- `app.inspect()` vérifie le câblage et les métadonnées sans démarrer les services ni ouvrir de port.
- `app.start()` puis `app.fetch(request)` exercent l’application, les gardes et la validation en mémoire. Utilisez une URL absolue.
- `app.listen(0)` et une requête réseau vers `http://127.0.0.1:` suivi de `app.port` couvrent aussi le transport, les limites de corps, les quotas et les métriques.

## Isoler l’état

Créez une application par test concurrent. Placez le nettoyage dans `finally`. Arrêtez l’application avant de changer de mode. Ajoutez un refus d’accès, un JSON mal formé, un identifiant inconnu et un arrêt au scénario nominal. Comparez les statuts et codes stables en ignorant les identifiants de requête générés.
