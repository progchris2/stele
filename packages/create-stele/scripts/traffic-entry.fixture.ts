export {};
const entry = "./main.ts";
const { application } = await import(entry);
const emit = (event: string) => process.send?.({ event, at: Date.now() });
let reported = false;
const observer = setInterval(() => {
  if (process.exitCode === 1 && !reported) { reported = true; emit("shutdown:timeout-observed"); }
}, 5);
observer.unref();
process.on("message", (message: unknown) => {
  if ((message as { command?: string }).command === "retry") {
    void (async () => {
      // Producer settlement precedes Kernel transport bookkeeping. Retry only
      // through the generated public shutdown API, with a bounded deadline.
      const deadline = Date.now() + 2_000;
      while (true) {
        try { await application.stop(); return; } catch (error) {
          if (Date.now() >= deadline) throw error;
          emit("shutdown:retry-deferred");
          await Bun.sleep(10);
        }
      }
    })().then(() => {
      emit("shutdown:retry-complete");
      process.disconnect?.();
    }).catch((error: unknown) => { console.error(error); process.exitCode = 1; emit("shutdown:retry-failed"); process.disconnect?.(); });
  }
  if ((message as { command?: string }).command === "disconnect") process.disconnect?.();
});
emit("entry:ready");
