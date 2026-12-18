import { Hono, type Context } from "hono";
class Users {
  show(context: Context) {
    return context.json({ id: context.req.param("id") });
  }
}
const app = new Hono();
const users = new Users();
app.get("/users/:id", users.show);
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch });
console.log(server.port);
