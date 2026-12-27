import type { MongoService } from "stele-mongodb";
import { {{name}}, type {{name}}Fields } from "{{entityPath}}";
import type { {{name}}Repository } from "{{portPath}}";

type Stored{{name}} = {{name}}Fields & { _id: string };

export class Mongo{{name}}Repository implements {{name}}Repository {
  constructor(private readonly mongo: MongoService) {}

  private rows() {
    return this.mongo.collection<Stored{{name}}>("{{table}}");
  }

  async insert(item: {{name}}) {
    const { id, ...fields } = item;
    await this.rows().insertOne({ _id: id, ...fields });
  }

  async findById(id: string) {
    const doc = await this.rows().findOne({ _id: id });
    return doc ? new {{name}}(doc._id, doc) : undefined;
  }

  async paginate(page: number, perPage: number) {
    const total = await this.rows().countDocuments();
    const rows = await this.rows().find({}, {
      sort: { _id: 1 }, skip: (page - 1) * perPage, limit: perPage,
    });
    const data = rows.map(row => new {{name}}(row._id, row));
    return { data, total, page, perPage, lastPage: Math.ceil(total / perPage) };
  }

  async replace(id: string, fields: {{name}}Fields) {
    const result = await this.rows().updateOne({ _id: id }, { $set: fields });
    return result.matchedCount ? new {{name}}(id, fields) : undefined;
  }

  async delete(id: string) {
    return (await this.rows().deleteOne({ _id: id })).deletedCount > 0;
  }
}
