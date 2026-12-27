import type { DatabaseService } from "stele-database";
import { User } from "../../domain/entities/User";
import type { UserRepository } from "../../domain/ports/UserRepository";
import { usernameConflict } from "./usernameConflict";

type UserRow = { id: string; username: string };

export class SqlUserRepository implements UserRepository {
  constructor(private readonly db: DatabaseService) {}

  async insert(user: User) {
    try {
      await this.db
        .table<UserRow>("users")
        .insert({ id: user.id, username: user.username });
      return true;
    } catch (error) {
      if (usernameConflict(error)) return false;
      throw error;
    }
  }

  async findById(id: string) {
    const row = await this.db.table<UserRow>("users").where("id", id).first();
    return row && new User(row.id, row.username);
  }
}
