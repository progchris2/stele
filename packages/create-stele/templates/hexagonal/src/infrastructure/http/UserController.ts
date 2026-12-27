import {
  Controller,
  HttpException,
  type HttpContext,
  type Inject,
} from "stele-core";
import {
  CreateUser,
  UsernameTaken,
} from "../../application/use-cases/CreateUser";
import { GetUser, UserNotFound } from "../../application/use-cases/GetUser";
import { REQUEST_ID } from "../../bootstrap/tokens";
import { InvalidUsername } from "../../domain/entities/User";
import type { CreateUserInput } from "./CreateUserInput";

export class UserController extends Controller {
  static readonly inject = [
    CreateUser,
    GetUser,
    REQUEST_ID,
  ] as const satisfies Inject<typeof UserController>;

  constructor(
    private readonly createUser: CreateUser,
    private readonly getUser: GetUser,
    private readonly requestId: string,
  ) {
    super();
  }

  async create(ctx: HttpContext<"/", CreateUserInput>) {
    try {
      const user = await this.createUser.execute(ctx.validated.body.username);
      return Response.json(
        { user, requestId: this.requestId },
        {
          status: 201,
          headers: { Location: "/users/" + user.id },
        },
      );
    } catch (error) {
      if (error instanceof InvalidUsername)
        throw HttpException.unprocessable({
          code: "INVALID_USERNAME",
          detail: error.message,
        });
      if (error instanceof UsernameTaken)
        throw HttpException.conflict({ code: "USERNAME_TAKEN" });
      throw error;
    }
  }

  async show(ctx: HttpContext<"/:id">) {
    try {
      const user = await this.getUser.execute(ctx.params.id);
      return { user, requestId: this.requestId };
    } catch (error) {
      if (error instanceof UserNotFound)
        throw HttpException.notFound({ code: "USER_NOT_FOUND" });
      throw error;
    }
  }
}
