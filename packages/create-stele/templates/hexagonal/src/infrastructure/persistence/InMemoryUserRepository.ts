import type { User } from "../../domain/entities/User";
import type { UserRepository } from "../../domain/ports/UserRepository";

export class InMemoryUserRepository implements UserRepository {
  private readonly users = new Map<string, User>();
  private readonly names = new Set<string>();

  async insert(user: User): Promise<boolean> {
    if (this.names.has(user.username)) return false;
    if (this.users.has(user.id)) throw new Error("Duplicate user ID");
    this.names.add(user.username);
    this.users.set(user.id, user);
    return true;
  }

  async findById(id: string) {
    return this.users.get(id);
  }
}
