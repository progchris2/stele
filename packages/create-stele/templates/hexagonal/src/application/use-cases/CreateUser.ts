import { User } from "../../domain/entities/User";
import type { IdGenerator } from "../../domain/ports/IdGenerator";
import type { UserRepository } from "../../domain/ports/UserRepository";

export class UsernameTaken extends Error {}

export class CreateUser {
  constructor(
    private readonly users: UserRepository,
    private readonly ids: IdGenerator,
  ) {}

  async execute(username: string): Promise<User> {
    const user = new User(this.ids.next(), username);
    if (!(await this.users.insert(user))) throw new UsernameTaken();
    return user;
  }
}
