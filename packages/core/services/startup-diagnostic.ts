export type StartupPhase =
  "composition" | "resources" | "database" | "redis" | "routes" | "kernel";
type Diagnostic = {
  event: "startup_failed";
  phase: StartupPhase;
  code: string;
};

const phases = new WeakMap<object, StartupPhase>();
const inherited = new WeakMap<object, Diagnostic>();

// Metadata preserves the original rejection and never retains driver text.
export function markStartupFailure(
  error: unknown,
  phase: StartupPhase,
  original?: unknown,
): void {
  if (typeof error === "object" && error !== null && !phases.has(error)) {
    phases.set(error, phase);
    if (original !== undefined)
      inherited.set(error, { ...startupDiagnostic(original), phase });
  }
}

export function startupDiagnostic(error: unknown): Diagnostic {
  let phase: StartupPhase = "composition";
  let code = "STARTUP_FAILED";

  if (typeof error === "object" && error !== null) {
    const saved = inherited.get(error);
    if (saved) return { ...saved };
    phase = phases.get(error) ?? phase;

    try {
      const candidate = (error as { code?: unknown }).code;
      if (
        typeof candidate === "string" &&
        [
          "ECONNREFUSED",
          "ETIMEDOUT",
          "ENOTFOUND",
          "EADDRINUSE",
          "28P01",
          "3D000",
          "INVALID_BODY_LIMIT",
          "INVALID_METRICS_PORT",
        ].includes(candidate)
      ) {
        code = candidate;
      } else if (phase === "redis") {
        const message = (error as { message?: unknown }).message;

        if (typeof message === "string") {
          if (/^(NOAUTH|WRONGPASS|NOPERM)(?:\s|$)/.test(message))
            code = message.split(/\s/, 1)[0]!;
          else if (message.startsWith("ERR AUTH "))
            code = "REDIS_AUTH_CONFIGURATION";
        }
      }
    } catch {
      // Untrusted error accessors must not disrupt the safe diagnostic.
    }
  }
  return { event: "startup_failed", phase, code };
}
