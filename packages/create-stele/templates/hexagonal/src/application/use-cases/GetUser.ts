import type { User } from "../../domain/entities/User";
import type { UserRepository } from "../../domain/ports/UserRepository";

export class UserNotFound extends Error {}

export class GetUser {
  constructor(private readonly users: UserRepository) {}

  async execute(id: string): Promise<User> {
    const user = await this.users.findById(id);
    if (!user) throw new UserNotFound();
    return user;
  }
}
