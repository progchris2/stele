# stele-auth

> Local candidate · version de travail. The commands below target the next release. Les commandes ci-dessous visent la prochaine publication.

JWT/OIDC authentication guard for [Stele](https://github.com/progchris2/stele). Uses [jose](https://github.com/panva/jose) for JWT verification and JWKS rotation. Requires Bun 1.4.2 or newer.

## Installation

```sh
bun add stele-core@^1.2.0 stele-auth@0.1.0
```

## Usage

Set the following environment variables:

| Variable | Required | Description |
|---|---|---|
| `JWKS_URL` | Yes | URL of the JWKS endpoint (e.g. `https://auth.example.com/.well-known/jwks.json`) |
| `JWT_ISSUER` | No | Expected `iss` claim |
| `JWT_AUDIENCE` | No | Expected `aud` claim |

```ts
import { Application, ConfigService, Controller, HttpContext, RouteGroup, Router } from "stele-core";
import { AuthGuard } from "stele-auth";
import type { JWTPayload } from "stele-auth";

class Profile extends Controller {
  show(ctx: HttpContext) {
    const auth = ctx.state.get("auth") as JWTPayload;
    return Response.json({ sub: auth.sub });
  }
}

class ApiGroup extends RouteGroup {
  override readonly guards = [AuthGuard];

  register(router: Router): void {
    router.get("/me", Profile, "show");
  }
}

class App extends Application {
  override readonly groups = [ApiGroup];
}

const app = new App({
  config: new ConfigService({
    JWKS_URL: "https://auth.example.com/.well-known/jwks.json",
    JWT_ISSUER: "https://auth.example.com",
    JWT_AUDIENCE: "my-api",
  }),
});
await app.listen(3000);
```

`AuthGuard` checks:
- Presence of the `Authorization: Bearer <token>` header.
- Token signature against the remote JWKS (supports key rotation automatically).
- `iss` and `aud` claims when configured.
- A required `exp` claim, plus `nbf` when present.

On success, `ctx.state.get("auth")` contains the verified JWT payload. On any failure the guard returns `false` and the framework responds with 403.

---

# stele-auth (français)

Guard d'authentification JWT/OIDC pour [Stele](https://github.com/progchris2/stele). Utilise [jose](https://github.com/panva/jose) pour la vérification JWT et la rotation JWKS. Nécessite Bun 1.4.2 ou plus récent.

## Installation

```sh
bun add stele-core@^1.2.0 stele-auth@0.1.0
```

## Utilisation

Définissez les variables d'environnement suivantes :

| Variable | Requis | Description |
|---|---|---|
| `JWKS_URL` | Oui | URL du point de terminaison JWKS |
| `JWT_ISSUER` | Non | Valeur attendue du claim `iss` |
| `JWT_AUDIENCE` | Non | Valeur attendue du claim `aud` |

```ts
import { Application, ConfigService, Controller, HttpContext, RouteGroup, Router } from "stele-core";
import { AuthGuard } from "stele-auth";
import type { JWTPayload } from "stele-auth";

class Profile extends Controller {
  show(ctx: HttpContext) {
    const auth = ctx.state.get("auth") as JWTPayload;
    return Response.json({ sub: auth.sub });
  }
}

class GroupeApi extends RouteGroup {
  override readonly guards = [AuthGuard];

  register(router: Router): void {
    router.get("/moi", Profile, "show");
  }
}
```

`AuthGuard` vérifie :
- La présence de l'en-tête `Authorization: Bearer <token>`.
- La signature du token par rapport au JWKS distant (rotation de clés automatique).
- Les claims `iss` et `aud` si configurés.
- La présence du champ d’expiration `exp` et sa validité.

En cas de succès, `ctx.state.get("auth")` contient le payload JWT vérifié. En cas d'échec, le guard retourne `false` et le framework répond avec 403.
