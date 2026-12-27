import { bind, factory, HttpContext, type ConfigService } from "stele-core";
import { CreateUser } from "../application/use-cases/CreateUser";
import { GetUser } from "../application/use-cases/GetUser";
import { userRepository } from "./persistence";
import { UuidGenerator } from "../infrastructure/UuidGenerator";
import { ID_GENERATOR, REQUEST_ID, USER_REPOSITORY } from "./tokens";

export function providers(config: ConfigService) {
  return [
    userRepository(config),
    bind(ID_GENERATOR, UuidGenerator).transient(),
    factory(REQUEST_ID, (ctx) => ctx.requestId, [HttpContext]).request(),
    bind(CreateUser, CreateUser, [USER_REPOSITORY, ID_GENERATOR]).request(),
    bind(GetUser, GetUser, [USER_REPOSITORY]).singleton(),
  ];
}
