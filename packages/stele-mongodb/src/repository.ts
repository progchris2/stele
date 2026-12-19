import type {
  Document,
  Filter,
  InferIdType,
  UpdateFilter,
  WithId,
} from "mongodb";
import { type Inject, Service } from "stele-core";
import type { MongoFindOptions, MongoInsert, MongoSession } from "./collection";
import { MongoService } from "./mongo.service";

type Changes<Row> = Partial<Omit<Row, "_id">> & { _id?: never };

export abstract class MongoRepository<Row extends Document> extends Service {
  static readonly inject = [MongoService] as const satisfies Inject<
    typeof MongoRepository
  >;
  abstract readonly collection: string;

  constructor(protected readonly db: MongoSession) {
    super();
  }

  protected documents() {
    return this.db.collection<Row>(this.collection);
  }

  private byId(id: InferIdType<Row>): Filter<Row> {
    if (id == null) throw new TypeError("Expected a MongoDB identifier");
    // Match a literal value even if an object is passed from JavaScript.
    return { _id: { $eq: id } } as Filter<Row>;
  }

  async findById(id: InferIdType<Row>): Promise<WithId<Row> | undefined> {
    return this.findOneBy(this.byId(id));
  }

  findAll(options?: MongoFindOptions) {
    return this.findBy({}, options);
  }

  findBy(filter: Filter<Row>, options?: MongoFindOptions) {
    return this.documents().find(filter, options);
  }

  async findOneBy(filter: Filter<Row>): Promise<WithId<Row> | undefined> {
    return (await this.documents().findOne(filter)) ?? undefined;
  }

  count(filter?: Filter<Row>) {
    return this.documents().countDocuments(filter);
  }

  async create(document: MongoInsert<Row>): Promise<InferIdType<Row>> {
    const result = await this.documents().insertOne(document);
    if (!result.acknowledged) throw new Error("Unacknowledged MongoDB insert");
    return result.insertedId;
  }

  async update(id: InferIdType<Row>, changes: Changes<Row>): Promise<number> {
    const fields = Object.entries(changes);
    if (
      !fields.length ||
      fields.some(
        ([key, value]) =>
          !key ||
          key === "_id" ||
          key.startsWith("$") ||
          key.includes(".") ||
          value === undefined,
      )
    )
      throw new TypeError("Expected defined, mutable top-level MongoDB fields");
    const result = await this.documents().updateOne(this.byId(id), {
      $set: Object.fromEntries(fields),
    } as UpdateFilter<Row>);
    if (!result.acknowledged) throw new Error("Unacknowledged MongoDB update");
    return result.modifiedCount;
  }

  async delete(id: InferIdType<Row>): Promise<number> {
    const result = await this.documents().deleteOne(this.byId(id));
    if (!result.acknowledged) throw new Error("Unacknowledged MongoDB delete");
    return result.deletedCount;
  }
}
