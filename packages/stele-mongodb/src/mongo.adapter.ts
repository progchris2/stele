import { MongoClient } from "mongodb";

export interface MongoConnector {
  connect(url: string): MongoClient | Promise<MongoClient>;
}

/** The service pings the lazy client before admitting work. */
export class MongoAdapter {
  static connect(url: string): MongoClient {
    // Require a database path. The driver's implicit "test" database is
    // indistinguishable from an explicitly selected database after parsing.
    if (!/^mongodb(?:\+srv)?:\/\/[^/?#]+\/[^/?#]+(?:\?[^#]*)?$/.test(url))
      throw new TypeError("Expected a MONGODB_URL with a database name");
    try {
      return new MongoClient(url);
    } catch {
      // URI parser errors may include credentials.
      throw new TypeError("Invalid MONGODB_URL");
    }
  }
}
