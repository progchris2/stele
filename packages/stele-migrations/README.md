# Stele Migrations

Generate and run migrations, simulate reviews and maintain their histories with Bun 1.4.2 or newer. The module reads the target project's `stele.config.ts`, TypeScript installation and persistence adapters. Its only package dependency is `stele-scheduler`.

## From a Bun project

Install `stele-migrations` directly to use its API. For command-line use, install `@progchris/stele-cli` or keep using the `stele` binary provided by `stele-core`.

```ts
import { checkSchedule, Project } from "stele-migrations";

const project = await Project.open(process.cwd());
const schedule = await checkSchedule(project, "status");
console.log(schedule.status, schedule.nextRunAt);
```

Open a fresh project for each check. Use `"dry-run"` for a preview and `"once"` to process a due cleanup. The scheduler uses local SQLite unless distributed coordination is configured. A disabled schedule leaves the project unchanged.

The main entry point also exports `migrationCommand(args)` for CLI integrations. It expects a complete command beginning with `migration:`, reads the current working directory and may prompt or set the process exit code. Use `stele-migrations/config` for `defineConfig` and the configuration types. The `/project` and `/resource` entry points provide source inspection and schema generation for the CLI. The `/scheduler` entry point runs checks in a separate process.

To migrate to one file, move the default export of `stele-orm.config.ts` into the `orm` property of `defineConfig` in `stele.config.ts`, together with its imports and any database checks. Keep the same `dialect`, `directory` and `entities`. Generation, review and execution use this block when present and otherwise read the standalone file.

## Existing projects

The extraction preserves all paths, scheduled checkpoints, receipt formats and cleanup keys. Keep `.stele/scheduler/` and the private `.cleanup/` directory next to the baseline history. Shared deployments must keep histories, recovery data and reports on the same persistent storage across machines. Resume with the same options and idempotency key. A mismatch blocks the operation.

See the [CLI guide](https://github.com/progchris2/stele/blob/main/apps/website/src/content/docs/cli.md) for the persistence, simulation, retention and recovery options.
