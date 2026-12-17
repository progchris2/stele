import { Atelier } from "./src/application";
const app = new Atelier();
process.once("SIGTERM", app.shutdown.bind(app));
process.once("SIGINT", app.shutdown.bind(app));
await app.listen();
if (app.port !== undefined)
  console.log(JSON.stringify({ event: "listening", port: app.port }));
