import {
  Application,
  Controller,
  HttpContext,
  InMemoryLoggerAdapter,
  RouteGroup,
  type Router,
} from "../../packages/core";

class Users extends Controller {
  show(context: HttpContext<"/users/:id">) {
    return { id: context.params.id };
  }
}
class Routes extends RouteGroup {
  register(router: Router) {
    router.get("/users/:id", Users, "show");
  }
}
class Api extends Application {
  override readonly groups = [Routes];
}
const app = new Api({ logger: new InMemoryLoggerAdapter("error") });
await app.listen(0);
console.log(app.port);
