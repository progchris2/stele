import type { IdGenerator } from "../domain/ports/IdGenerator";

export class UuidGenerator implements IdGenerator {
  next() {
    return crypto.randomUUID();
  }
}
