import { EntityRepository } from "stele-orm";
import { {{name}}Entity } from "{{ormEntityPath}}";
import * as connection from "{{connectionPath}}";
import { {{name}}, type {{name}}Fields } from "{{entityPath}}";
import type { {{name}}Repository } from "{{portPath}}";

export class {{name}}Entities extends EntityRepository<{{name}}Entity> {
  static override readonly inject = [connection.{{databaseClass}}] as const;
  override readonly entity = {{name}}Entity;
}

export class Orm{{name}}Repository implements {{name}}Repository {
  constructor(private readonly rows: {{name}}Entities) {}

  async insert(item: {{name}}) {
    await this.rows.create({ ...item });
  }

  async findById(id: string) {
    const row = await this.rows.findById(id);
    return row && new {{name}}(row.id, row);
  }

  async paginate(page: number, perPage: number) {
    const result = await this.rows.paginate(page, perPage);
    return { ...result, data: result.data.map(row => new {{name}}(row.id, row)) };
  }

  async replace(id: string, fields: {{name}}Fields) {
    const row = await this.rows.update(id, fields);
    return row && new {{name}}(row.id, row);
  }

  async delete(id: string) {
    return (await this.rows.delete(id)) > 0;
  }
}
