import { spawn } from "bun";

function peer(...args: string[]) {
  return spawn([".venv/bin/python", "-B", "python/peer.py", ...args], {
    env: { ...process.env, PYTHONPATH: "gen/python" },
    stdout: "pipe",
    stderr: "inherit",
    timeout: 15_000,
    killSignal: "SIGKILL",
  });
}

async function ready(stream: ReadableStream<Uint8Array>) {
  let line = "";
  for await (const chunk of stream) {
    line += new TextDecoder().decode(chunk);
    if (!line.includes("\n")) continue;
    const port = Number(line);
    if (Number.isInteger(port) && port > 0 && port <= 65535)
      return String(port);
    break;
  }
  throw new Error("Python server failed to announce its listening port");
}

const server = peer("server");
try {
  const client = peer("client", await ready(server.stdout));
  try {
    const report = await new Response(client.stdout).text();
    if ((await client.exited) !== 0) throw new Error("Python client failed");
    process.stdout.write(report);
  } finally {
    if (client.exitCode === null) client.kill("SIGKILL");
    await client.exited;
  }
} finally {
  server.kill("SIGTERM");
  await server.exited;
}
if (server.exitCode !== 0) throw new Error("Python server failed");
