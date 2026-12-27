export type {{name}}Fields = {
{{fieldTypes}}
};

export class {{name}} {
{{declarations}}

  constructor(readonly id: string, fields: {{name}}Fields) {
{{assignments}}
  }
}
