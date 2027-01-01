# @progchris/stele-cli

Generate Stele components, install project templates and manage migrations from the project root. Requires Bun 1.4.2 or newer.

Projects that already get the `stele` command from `stele-core` can keep their existing setup, including imports from `stele-core/cli`. To use the standalone command in a tooling workspace, install it there with TypeScript for registration and entity inspection.

```sh
bun add --dev @progchris/stele-cli typescript
bun run stele --help
bun run stele co OrderItem --dry-run
bun run stele template list
```

Run `bun run stele --version` from the project root. A project that declares only `stele-core` gets its installed core version. A project that explicitly declares `@progchris/stele-cli` gets the CLI version, even if it also declares `stele-core`. This stays consistent when package managers link different launchers. Both support the same options and use the same project files.

## Project configuration

An existing `stele.config.ts` works unchanged. New projects using the standalone package can import its configuration helper directly.

```ts
import { defineConfig } from "@progchris/stele-cli/config";

export default defineConfig({
  architecture: "hexagonal",
  drivers: ["database"],
});
```

The generator reads the architecture and persistence options from this file. Local templates in `.stele/templates/` override the packaged versions. Copy an official template with `bun run stele template add controller`, then edit `.stele/templates/controller/controller.ts.tpl`.

Projects with Stele Core can import the same helper from `stele-core/cli`. For ORM registration, keep `orm.entities` as a literal array inside `defineConfig({ ... })`. The generator updates this list directly. Projects without an inline block keep using `stele-orm.config.ts`.

## Resources and migrations

```sh
bun run stele generate resource Product --fields name:string,price:number --register --dry-run
bun run stele migration:status
bun run stele migration:cleanup --dry-run --json
```

Use `--register` to wire a resource into the application and generate migrations offline. Review the generated files before applying migrations. The CLI delegates the migration lifecycle to `stele-migrations`. It keeps the application's existing database settings, migration history, cleanup receipts and schedule checkpoints.

Generated application code uses the framework and the project's selected persistence packages. Install those in the application that runs the generated code.
