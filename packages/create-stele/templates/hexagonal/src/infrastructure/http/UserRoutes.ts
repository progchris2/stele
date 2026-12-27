import { RouteGroup, type Router } from "stele-core";
import { CreateUserInput } from "./CreateUserInput";
import { UserController } from "./UserController";

export class UserRoutes extends RouteGroup {
  override readonly prefix = "/users";

  register(router: Router) {
    router.post("/", UserController, "create", {
      validator: CreateUserInput,
      docs: {
        summary: "Create a user",
        responses: {
          201: "Created",
          400: "Invalid JSON or missing username",
          409: "Username taken",
          415: "Expected JSON",
          422: "Invalid username",
        },
      },
    });
    router.get("/:id", UserController, "show", {
      docs: {
        summary: "Get a user",
        responses: { 200: "User", 404: "Unknown user" },
      },
    });
  }
}
