import { Playground } from "./src/application";
import { Website } from "./src/website";

const origin = process.env.SITE_URL;
const origins = origin ? [new URL(origin).origin] : undefined;
const app = Bun.argv.includes("--site")
  ? await Website.create(origins)
  : new Playground(origins);

await app.listen(Number(process.env.PORT ?? 4545));
console.log("Stele listening on port " + app.port);
process.once("SIGINT", app.stop.bind(app));
process.once("SIGTERM", app.stop.bind(app));
