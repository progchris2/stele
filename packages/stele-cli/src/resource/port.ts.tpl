import type { {{name}}, {{name}}Fields } from "{{entityPath}}";

export interface {{name}}Page {
  data: {{name}}[];
  total: number;
  page: number;
  perPage: number;
  lastPage: number;
}

export interface {{name}}Repository {
  insert(item: {{name}}): Promise<void>;
  findById(id: string): Promise<{{name}} | undefined>;
  paginate(page: number, perPage: number): Promise<{{name}}Page>;
  replace(id: string, fields: {{name}}Fields): Promise<{{name}} | undefined>;
  delete(id: string): Promise<boolean>;
}
