import { EntityRepository } from "stele-orm";
import { User } from "../../domain/entities/User";
import type { UserRepository } from "../../domain/ports/UserRepository";
import { UserEntity } from "./entities/UserEntity";
import { UserDatabase } from "./UserDatabase";
import { usernameConflict } from "./usernameConflict";

export class UserEntities extends EntityRepository<UserEntity> {
  static override readonly inject = [UserDatabase] as const;
  readonly entity = UserEntity;
}

export class OrmUserRepository implements UserRepository {
  constructor(private readonly entities: UserEntities) {}

  async insert(user: User) {
    try {
      await this.entities.create({ id: user.id, username: user.username });
      return true;
    } catch (error) {
      if (usernameConflict(error)) return false;
      throw error;
    }
  }

  async findById(id: string) {
    const entity = await this.entities.findById(id);
    return entity && new User(entity.id, entity.username);
  }
}
