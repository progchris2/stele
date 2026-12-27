import { RouteGroup, type Router } from "stele-core";
import { {{name}}Controller } from "{{controllerPath}}";
import { {{name}}Input, {{name}}PageInput } from "{{inputPath}}";

export class {{name}}Routes extends RouteGroup {
  override readonly prefix = "/{{plural}}";

  override register(router: Router) {
    router.post("/", {{name}}Controller, "create", {
      validator: {{name}}Input,
      docs: { summary: "Create {{name}}", responses: { 201: "Created", 400: "Invalid body", 415: "Expected JSON" } },
    });
    router.get("/", {{name}}Controller, "index", {
      validator: {{name}}PageInput,
      docs: { summary: "List {{plural}}", responses: { 200: "Page", 400: "Invalid pagination" } },
    });
    router.get("/:id", {{name}}Controller, "show", {
      docs: { summary: "Get {{name}}", responses: { 200: "{{name}}", 404: "Not found" } },
    });
    router.put("/:id", {{name}}Controller, "update", {
      validator: {{name}}Input,
      docs: { summary: "Replace {{name}}", responses: { 200: "Updated", 400: "Invalid body", 404: "Not found", 415: "Expected JSON" } },
    });
    router.delete("/:id", {{name}}Controller, "remove", {
      docs: { summary: "Delete {{name}}", responses: { 204: "Deleted", 404: "Not found" } },
    });
  }
}
