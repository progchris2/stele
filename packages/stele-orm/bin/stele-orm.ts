#!/usr/bin/env bun
import { runCli } from "../src/cli";

try {
  const lines = await runCli(process.argv.slice(2));
  process.stdout.write(lines.join("\n") + "\n");
} catch (error) {
  const message =
    error instanceof Error ? error.message : "Migration command failed";
  const safe = message.replace(
    /(?:mysql|postgres(?:ql)?|sqlite):\/\/\S+/gi,
    "[database URL]",
  );
  process.stderr.write("stele-orm: " + safe + "\n");
  process.exitCode = 1;
}
