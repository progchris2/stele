import { run } from "./command";

/** Both the standalone CLI and the legacy core binary use this entry point. */
export async function main(args: string[], version?: string) {
  try {
    const output = await run(args, version);
    if (output) process.stdout.write(output + "\n");
  } catch (error) {
    process.stderr.write(
      (error instanceof Error ? error.message : String(error)).replace(
        /(?:mongodb(?:\+srv)?|mysql|postgres(?:ql)?|sqlite):\/\/\S+/gi,
        "[database URL]",
      ) + "\n",
    );
    process.exitCode = 1;
  }
}
