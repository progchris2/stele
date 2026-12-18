# stele-core 1.1.0

Stele est un framework HTTP TypeScript pour Bun 1.4.2 ou supérieur. Toutes les classes publiques s’importent depuis `stele-core`. Pour installer une archive locale, exécuter `bun add ./stele-core-1.1.0.tgz` dans le projet consommateur.

## Démarrer

### Première application

```ts
import {
  Application, Controller, HttpContext, Module, RouteGroup, Router, Service, type Inject,
} from "stele-core";

class UserService extends Service {
  find(id: string) {
    return { id };
  }
}

class UserController extends Controller {
  static readonly inject = [UserService] as const satisfies Inject<typeof UserController>;

  constructor(private readonly users: UserService) {
    super();
  }

  findById(context: HttpContext<"/:id">) {
    return this.users.find(context.params.id);
  }
}

class UserRoutes extends RouteGroup {
  override readonly prefix = "/users";

  register(router: Router) {
    router.get("/:id", UserController, "findById");
  }
}

class UserModule extends Module {
  override readonly groups = [UserRoutes];
}

class App extends Application {
  override readonly modules = [UserModule];
}

const app = new App();
await app.listen();
```

Lancer le fichier avec Bun puis appeler `GET /users/42`. La réponse JSON est `{"id":"42"}`. Pour une application simple, on peut aussi déclarer `override readonly groups = [UserRoutes]` directement sur `App`.

## Composants et injection

En 1.1.0, exécuter `tsc --noEmit` en mode strict. Lors de l’enregistrement d’une route, TypeScript compare les classes de `inject` aux paramètres du constructeur du contrôleur et des services déclarés, ainsi qu’aux gardes, middlewares et validateurs fournis dans les options de la route. Les dépendances obligatoires absentes, les entrées en trop et les types incompatibles sont signalés sur les tuples. Les paramètres optionnels et les sous-classes compatibles restent admis.

Pour migrer depuis 1.0.1, ajouter `as const` aux listes de plusieurs services. Déclarer `static readonly inject = [UserService] as const satisfies Inject<typeof UserController>;` contrôle aussi la déclaration elle-même. Employer cette forme pour les services, modules, groupes, gardes et sondes enregistrés indépendamment. Conserver les types concrets des classes jusqu’à leur enregistrement.

TypeScript compare les structures. Deux services aux membres identiques restent interchangeables à moins de déclarer une marque privée distincte dans chaque classe. Ni un type déjà élargi à `Component<T>`, ni un cast vers `any`, ni l’exécution directe par Bun ne permettent de vérifier l’ordre des types effacés. Au démarrage, Stele contrôle les classes, les cases manquantes, l’arité minimale exposée par le constructeur et les cycles.

- Déclarer les classes des dépendances dans `static readonly inject`, dans l’ordre du constructeur. Les dépendances doivent étendre `Service`. Stele ne demande aucun décorateur ni métadonnée de réflexion.
- Un démarrage crée une instance de chaque classe demandée par le graphe. Les services partagés sont lancés après leurs dépendances et arrêtés dans l’ordre inverse. Déclarer les services à lancer même sans consommateur dans `services` sur le module ou l’application.
- Garder les constructeurs sans effet de bord. Ouvrir les connexions dans `override async start()` et les fermer dans `override async stop()`. Un service dont le démarrage échoue doit pouvoir nettoyer une acquisition partielle.
- Une dépendance circulaire ou un constructeur auquel il manque un argument obligatoire empêche le démarrage. L’ordre et les types métier des arguments restent à vérifier dans le code applicatif.
- Les contrôleurs sont partagés entre les requêtes. Placer les données propres à la requête dans `context.state`. Éviter de stocker l’utilisateur courant sur `this`.

### Configuration et doubles de test

La classe `ConfigService` est injectable par constructeur comme les autres services. Elle fournit la configuration de l’application, y compris si elle est passée dans `new App({ config })`. L’application qui fournit cette instance reste responsable de sa durée de vie.

Pour remplacer un service dans les tests, importer `ServiceOverride`. Déclarer par exemple `class FakeUsers extends UserService {}`, puis construire `new App({ overrides: [new ServiceOverride(UserService, FakeUsers)] })`. Les deux noms résolvent la même instance par démarrage. La classe de remplacement doit hériter de la cible. Une seule substitution est autorisée par cible.

## Routes et contexte HTTP

`RouteGroup.register(router)` associe un chemin à une classe de contrôleur et au nom d’une méthode d’instance. Les verbes disponibles sont `get`, `post`, `put`, `patch`, `delete`, `head` et `options`. La table est fermée à la fin de l’enregistrement de chaque groupe. Un chemin comporte au plus 128 segments. Les noms de paramètres commencent par une lettre ASCII ou un souligné, puis acceptent aussi les chiffres et les tirets. Les valeurs sont reçues sous la forme encodée du chemin. Les champs fléchés, accesseurs et fonctions libres sont refusés comme actions.

| Élément | Utilisation |
|---|---|
| `HttpContext<"/:id/:tab?/*rest">` | Paramètres du chemin déclaré dans le groupe. `id` est obligatoire, `tab` est facultatif et `rest` reçoit le suffixe |
| `context.request`, `headers`, `method`, `signal` | Requête Web, en-têtes, verbe et annulation |
| `context.params`, `query`, `pathname` | Paramètres du chemin, instance de `URLSearchParams` et chemin de la requête |
| `context.requestId`, `state` | Identifiant corrélé à la réponse et `Map` locale à la requête |
| `context.validated` | Entrées transformées par le validateur avant l’appel du contrôleur |
| `context.draining` | Signal déclenché dès le début de l’arrêt. Fermer les flux en cours et observer aussi `context.signal` pour la déconnexion du client. |
| `context.track(response, promise)` | Attache le travail d’un producteur asynchrone à sa réponse pour coordonner l’arrêt |

Une méthode peut renvoyer une `Response`, une chaîne de texte, une valeur JSON ou une promesse correspondante. Une valeur `undefined` produit le statut 204.

### Middlewares et gardes

```ts
import { Guard, HttpContext, Middleware, Next } from "stele-core";

class RequireJson extends Guard {
  allows(ctx: HttpContext) {
    return ctx.headers.get("accept") === "application/json";
  }
}

class Correlation extends Middleware {
  async handle(ctx: HttpContext, next: Next) {
    const response = await next.run();
    response.headers.set("x-correlation-id", ctx.requestId);
    return response;
  }
}
```

Passer `{ middleware: [Correlation], guards: [RequireJson] }` en quatrième argument de `router.get`. Les listes peuvent aussi être déclarées dans les propriétés `middleware` et `guards` des classes englobantes.

Stele entre dans les middlewares de l’application, du module, du groupe puis de la route. Chaque middleware peut renvoyer une réponse immédiatement ou appeler `next.run()` une seule fois. Viennent ensuite les gardes dans le même ordre, la validation puis l’action. Une garde qui renvoie `false` produit une erreur 403. Les routes de santé intégrées ne traversent pas ces listes métier.

### Validation

Une classe dérivée de `Validator` expose des schémas Standard Schema V1 dans `readonly schemas`. Les clés prises en charge sont `body`, `params`, `query` et `headers`. Pour un schéma JSON `userSchema` fourni par l’application, déclarer `class UserInput extends Validator { readonly schemas = { body: userSchema } }`. Associer `{ validator: UserInput }` à la route et typer le contexte de l’action avec `HttpContext<"/", UserInput>`. Le type de `context.validated.body` correspond alors à la sortie du schéma. Seul un schéma `body` consomme le corps JSON.

Pour exiger un corps, déclarer aussi `override readonly bodyRequired = true` dans le validateur. Stele refuse alors un corps vide avec le statut 400 et exporte `requestBody.required` dans OpenAPI. La valeur JSON `null` reste soumise au schéma. Par défaut, le schéma décide du traitement de l’absence de corps et le catalogue ne déduit aucune obligation.

### Erreurs HTTP

Lever une `HttpException` dans une méthode pour produire une réponse `application/problem+json`. Utiliser des messages publiables. Les exceptions inattendues donnent une erreur 500 générique.

```ts
import { HttpException } from "stele-core";

throw new HttpException({
  status: 404,
  type: "https://example.com/problems/account-not-found",
  title: "Account not found",
  detail: "No account exists for this identifier.",
  code: "ACCOUNT_NOT_FOUND",
});
```

### Tests en mémoire

```ts
import { Application, Controller, HttpContext, RouteGroup, Router } from "stele-core";

class HelloController extends Controller {
  greet(ctx: HttpContext<"/:name">) {
    return { message: "Hello, " + ctx.params.name + "!" };
  }
}

class HelloRoutes extends RouteGroup {
  override readonly prefix = "/hello";

  register(router: Router): void {
    router.get("/:name", HelloController, "greet");
  }
}

class App extends Application {
  override readonly groups = [HelloRoutes];
}

const app = new App();
await app.start();
try {
  const response = await app.fetch(new Request("http://local/hello/Stele"));
  const body = await response.json() as { message: string };
  if (body.message !== "Hello, Stele!") throw new Error("Unexpected response");
} finally {
  await app.stop();
}
```

`start()` initialise le graphe sans ouvrir de port. `fetch()` exerce les routes, les contrôles HTTP applicatifs, les gardes et la validation. Pour vérifier le transport, les quotas, les métriques et la fermeture du port, utiliser `await app.listen(0)`, puis `fetch` sur `app.port`. Appeler `stop()` avant de changer de mode.

## Inspection et contrat OpenAPI

Avec `const catalog = await app.inspect()`, `catalog.routes` fournit les verbes, chemins, actions, contrôleurs et contrôles associés. Sur une application arrêtée, l’inspection instancie les composants et appelle les méthodes d’enregistrement, sans ouvrir de port ni lancer `Service.start()`. Laisser les constructeurs et l’enregistrement sans effet de bord. Pendant l’exécution elle réutilise le catalogue actif.

`catalog.openApi({ title: "Users", version: "1.0.0" })` produit un objet [OpenAPI 3.1.1](https://spec.openapis.org/oas/v3.1.1.html). Pour préciser la réponse, passer par exemple `{ docs: { summary: "Find a user", tags: ["Users"], responses: { 200: "Found", 404: "Missing" } } }` en quatrième argument de `router.get`. Le framework ne publie aucune route de documentation automatiquement.

- Les chemins facultatifs sont développés jusqu’à 32 variantes. Le suffixe libre est décrit par une variante vide et un paramètre avec l’extension `x-stele-wildcard`. Les clients doivent gérer explicitement les suffixes à plusieurs segments. L’export rejette les formes ambiguës.
- Les schémas proviennent de la méthode d’entrée [Standard JSON Schema](https://standardschema.dev/json-schema) du validateur, cible `draft-2020-12`. Le corps est décrit comme JSON. Les paramètres de chemin, de requête et les en-têtes utilisent les propriétés de premier niveau. Les références `$ref` et `$dynamicRef` doivent être résolues en amont.
- Sans convertisseur, le contrat signale les emplacements validés dans `x-stele-validation`. Il ne peut déduire ni les contraintes internes, ni les réponses, ni le mécanisme d’authentification des gardes. La validation à l’exécution reste active.

## Exploitation

- Par défaut, `listen()` lit `HOST` et `PORT` dans l’environnement et écoute sur `127.0.0.1:4444`. Pour un conteneur, configurer explicitement `HOST=0.0.0.0` et limiter les interfaces publiées. Une instance de `ConfigService` peut être transmise dans `config`. La taille maximale du corps HTTP est réglable avec `MAX_REQUEST_BODY_BYTES` de 1 à 16 384 octets.
- `GET /health/live` et `GET /health/ready` sont actifs par défaut. L’option `health: false` les désactive. Déclarer les classes `Probe` dans `probes`. Leur méthode `check()` doit produire `true`. Le délai de chaque sonde est de 750 ms par défaut et le cache de 250 ms, configurables via `probeBudgetMs` et `probeCacheMs`. `app.ready()` tient compte de `protected acceptsTraffic()` et du retrait dès l’arrêt.
- L’option `security` remplace la politique HTTP issue de la configuration. Les origines CORS sont explicites, par exemple `{ security: { allowedOrigins: ["https://client.example"] } }`. La configuration par environnement accepte notamment `CORS_ALLOWED_ORIGINS` et `CORS_ALLOW_CREDENTIALS`.
- Activer les quotas avec `{ rateLimit: { limit: 100, windowMs: 60000 } }`. Le stockage par défaut est local au processus. Avec `rateLimit.excludeHealth: true`, seuls les GET intégrés `/health/live` et `/health/ready` échappent au quota HTTP. Si ces routes sont exposées, limiter les appels en amont. Une classe `QuotaStore` peut fournir un compteur partagé. Sa méthode `consume(client, rule)` renvoie un délai en millisecondes, zéro pour autoriser. Ne déclarer dans `trustedProxies` que les adresses des relais contrôlés.
- `app.metrics` renvoie le texte des métriques. `METRICS_PORT` à zéro désactive l’écoute dédiée. Un port positif l’active sur `127.0.0.1`. Les logs par défaut utilisent Pino. `NODE_ENV=production` active la sortie structurée filtrée. Les messages libres doivent rester exempts de données sensibles.
- `stop()` retire la disponibilité et attend les requêtes et travaux déclarés avant de libérer les services. Le délai réseau `shutdownTimeoutMs` vaut 10 secondes par défaut. Le délai s’applique aussi à l’attente du démarrage en cours et au traitement en mémoire ou aux sondes encore actifs, par phase. Les services ont leur propre budget de nettoyage. Après expiration, le signal des requêtes en mémoire est annulé. Une opération qui ignore le signal peut continuer. En cas d’échec avec `hasPendingWork()` vrai, attendre la fin du travail et réessayer l’arrêt avant de redémarrer.

- `startupTimeoutMs` limite à 30 secondes par défaut l’attente du démarrage ou d’une inspection. Un démarrage tardif est retiré et les services acquis sont libérés après la fin de l’opération. Utiliser un superviseur externe pour les opérations qui ne se terminent jamais.

## Compatibilité

L’API publique exige des classes de composants et des méthodes d’instance. Les anciens handlers fonctionnels, routes YAML, conteneurs publics et sous-chemins d’import ont été retirés. Les programmes JavaScript restent libres d’utiliser des fonctions internes ou des bibliothèques tierces. Les contrôles portent sur ce que l’application enregistre auprès de Stele.
