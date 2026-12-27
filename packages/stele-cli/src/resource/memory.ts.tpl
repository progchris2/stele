import { {{name}}, type {{name}}Fields } from "{{entityPath}}";
import type { {{name}}Repository } from "{{portPath}}";

export class InMemory{{name}}Repository implements {{name}}Repository {
  private readonly rows = new Map<string, {{name}}>();

  async insert(item: {{name}}) {
    if (this.rows.has(item.id)) throw new Error("Duplicate {{name}} ID");
    this.rows.set(item.id, item);
  }

  async findById(id: string) {
    return this.rows.get(id);
  }

  async paginate(page: number, perPage: number) {
    const rows = [...this.rows.values()].sort((a, b) => a.id.localeCompare(b.id));
    const total = rows.length;
    const data = rows.slice((page - 1) * perPage, page * perPage);
    return { data, total, page, perPage, lastPage: Math.ceil(total / perPage) };
  }

  async replace(id: string, fields: {{name}}Fields) {
    if (!this.rows.has(id)) return undefined;
    const item = new {{name}}(id, fields);
    this.rows.set(id, item);
    return item;
  }

  async delete(id: string) {
    return this.rows.delete(id);
  }
}
