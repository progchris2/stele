# stele-upload

> Local candidate · version de travail. The commands below target the next release. Les commandes ci-dessous visent la prochaine publication.

Multipart file upload middleware for [Stele](https://github.com/progchris2/stele). Requires Bun 1.4.2 or newer.

## Installation

```sh
bun add stele-core@^1.2.0 stele-upload@0.1.0
```

## Usage

Set the server and route ceilings together. Parsing uses formData() and buffers the bounded multipart payload. On success the handler owns the files. This example discards them after inspection.

```ts
import { Application, ConfigService, Controller, HttpContext, RouteGroup, Router } from "stele-core";
import { UploadMiddleware } from "stele-upload";
import type { UploadResult } from "stele-upload";

class Files extends Controller {
  async save(ctx: HttpContext) {
    const upload = ctx.state.get("upload") as UploadResult;
    for (const file of upload.files) await Bun.file(file.tempPath).delete();
    return Response.json({ names: upload.files.map((file) => file.filename) });
  }
}

class UploadGroup extends RouteGroup {
  override readonly middleware = [UploadMiddleware];

  register(router: Router): void {
    router.post("/upload", Files, "save", { maxBodyBytes: 50_000_000 });
  }
}

class App extends Application {
  override readonly groups = [UploadGroup];
}

const app = new App({ transport: { maxRequestBodyBytes: 50_000_000, bufferRequestBody: false } });
await app.listen(3000);
```

The middleware:
- Checks that `Content-Type` is `multipart/form-data`; passes through other content types unchanged.
- Enforces a 50 MB total body limit by default (configurable via `maxTotalBytes`).
- Enforces an optional per-file size limit via `maxFileSizeBytes`.
- Sanitizes filenames — strips directory components, rejects `..` and null bytes, replaces unsafe characters with `_`.
- Writes each file to `<tmpdir>/stele-upload-<uuid>-<sanitized-name>`.
- Cleans up all written temp files if any error occurs during processing.
- Sets `ctx.state.get("upload")` to `{ fields: Record<string, string>, files: UploadedFile[] }`.

### Configuration

Pass options when registering the middleware through a custom subclass:

```ts
class MyUploadMiddleware extends UploadMiddleware {
  constructor(config: ConfigService) {
    super(config, { maxFileSizeBytes: 5_000_000, maxTotalBytes: 20_000_000 });
  }
}
```

---

# stele-upload (français)

Middleware de téléversement de fichiers multipart pour [Stele](https://github.com/progchris2/stele). Nécessite Bun 1.4.2 ou plus récent.

## Installation

```sh
bun add stele-core@^1.2.0 stele-upload@0.1.0
```

## Utilisation

Réglez aussi `transport.maxRequestBodyBytes` à 50 000 000 et `transport.bufferRequestBody` à false. Le décodage multipart charge en mémoire le corps borné. En cas de succès, le contrôleur doit déplacer ou supprimer les fichiers.

```ts
import { Application, ConfigService, Controller, HttpContext, RouteGroup, Router } from "stele-core";
import { UploadMiddleware } from "stele-upload";
import type { UploadResult } from "stele-upload";

class Files extends Controller {
  async save(ctx: HttpContext) {
    const upload = ctx.state.get("upload") as UploadResult;
    for (const file of upload.files) await Bun.file(file.tempPath).delete();
    return Response.json({ names: upload.files.map((file) => file.filename) });
  }
}

class GroupeTelechargement extends RouteGroup {
  override readonly middleware = [UploadMiddleware];

  register(router: Router): void {
    router.post("/telechargement", Files, "save", { maxBodyBytes: 50_000_000 });
  }
}

class App extends Application {
  override readonly groups = [GroupeTelechargement];
}
```

Le middleware :
- Vérifie que le `Content-Type` est `multipart/form-data` ; laisse passer les autres types sans modification.
- Applique une limite de 50 Mo sur le corps total (configurable via `maxTotalBytes`).
- Applique une limite optionnelle par fichier via `maxFileSizeBytes`.
- Nettoie les noms de fichiers — supprime les composants de répertoire, rejette `..` et les octets nuls, remplace les caractères non sécurisés par `_`.
- Écrit chaque fichier dans `<tmpdir>/stele-upload-<uuid>-<nom-nettoyé>`.
- Supprime tous les fichiers temporaires écrits en cas d'erreur.
- Expose le résultat dans `ctx.state.get("upload")` sous la forme `{ fields, files }`.
