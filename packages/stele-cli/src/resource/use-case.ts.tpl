{{entityImport}}import type { {{name}}Repository } from "{{portPath}}";

export class {{className}} {
  constructor(private readonly repository: {{name}}Repository) {}

{{method}}
}
