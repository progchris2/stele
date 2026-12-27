import { Service } from "stele-core";
import { {{name}}, type {{name}}Fields } from "{{entityPath}}";
import type { {{name}}Repository } from "{{portPath}}";
import { {{token}}_REPOSITORY } from "{{providersPath}}";

export class {{name}}Service extends Service {
  static readonly inject = [{{token}}_REPOSITORY] as const;

  constructor(private readonly repository: {{name}}Repository) {
    super();
  }

{{methods}}
}
