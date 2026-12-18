import { preview } from "astro";

await preview({ server: { host: "127.0.0.1", port: Number(process.env.PORT ?? 4321) } });
