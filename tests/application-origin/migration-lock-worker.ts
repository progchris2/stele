import { withMigrationLock } from "../../../scripts/database-operations";

try {
  await withMigrationLock(process.env.WORKER_DATABASE_URL!, async (client) => {
    await client.query("INSERT INTO public.o5_lock_events(value) VALUES ($1)", [
      process.env.WORKER_NAME,
    ]);
    await new Promise((resolve) =>
      setTimeout(resolve, Number(process.env.WORKER_DELAY)),
    );
    if (process.env.WORKER_FAIL === "true")
      throw new Error("synthetic worker failure");
  });
} catch {
  process.exitCode = 1;
}
