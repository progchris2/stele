import { MongoAdapter, MongoService } from "stele-mongodb";
import { User } from "../../domain/entities/User";
import type { UserRepository } from "../../domain/ports/UserRepository";

type UserDocument = { _id: string; username: string };

export class UserMongo extends MongoService {
  static override readonly adapter = {
    async connect(url: string) {
      const client = MongoAdapter.connect(url);
      try {
        await client
          .db()
          .collection<UserDocument>("users")
          .createIndex({ username: 1 }, { unique: true });
        return client;
      } catch (error) {
        await client.close();
        throw error;
      }
    },
  };
}

export class MongoUserRepository implements UserRepository {
  constructor(private readonly mongo: MongoService) {}

  async insert(user: User) {
    try {
      await this.mongo
        .collection<UserDocument>("users")
        .insertOne({ _id: user.id, username: user.username });
      return true;
    } catch (error) {
      if (
        error instanceof Error &&
        "code" in error &&
        error.code === 11000 &&
        "keyPattern" in error &&
        error.keyPattern &&
        typeof error.keyPattern === "object" &&
        "username" in error.keyPattern
      )
        return false;
      throw error;
    }
  }

  async findById(id: string) {
    const doc = await this.mongo
      .collection<UserDocument>("users")
      .findOne({ _id: id });
    return doc ? new User(doc._id, doc.username) : undefined;
  }
}
