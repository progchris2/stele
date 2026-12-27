import type { User } from "../entities/User";

export interface UserRepository {
  /** Check uniqueness and insert atomically. Return false if the username is taken. */
  insert(user: User): Promise<boolean>;
  findById(id: string): Promise<User | undefined>;
}
