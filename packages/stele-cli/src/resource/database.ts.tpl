import type { DatabaseService } from "stele-database";
import { {{name}}, type {{name}}Fields } from "{{entityPath}}";
import type { {{name}}Repository } from "{{portPath}}";

function hydrate(row: {{name}}) {
  return new {{name}}(row.id, {
{{decodeRow}}
  });
}

export class Sql{{name}}Repository implements {{name}}Repository {
  constructor(private readonly db: DatabaseService) {}

  private rows() {
    return this.db.table<{{name}}>("{{table}}");
  }

  async insert(item: {{name}}) {
    await this.rows().insert({ ...item });
  }

  async findById(id: string) {
    const row = await this.rows().where("id", id).first();
    return row && hydrate(row);
  }

  async paginate(page: number, perPage: number) {
    const result = await this.rows().orderBy("id").paginate(page, perPage);
    return { ...result, data: result.data.map(hydrate) };
  }

  async replace(id: string, fields: {{name}}Fields) {
    // MySQL reports zero changed rows when all values are unchanged.
    await this.rows().where("id", id).update(fields);
    return this.findById(id);
  }

  async delete(id: string) {
    return (await this.rows().where("id", id).delete()) > 0;
  }
}
