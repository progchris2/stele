import { Column, Entity } from "stele-orm";

export class {{name}}Entity extends Entity {
  static readonly table = "{{table}}";
  static readonly columns = {
    id: Column.string(36).primary(),
{{columns}}
  };

  declare id: string;
{{ormTypes}}
}
