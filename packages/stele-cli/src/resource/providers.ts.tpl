import { bind, Token, type ConfigService } from "stele-core";
import type { {{name}}Repository } from "{{portPath}}";
import { InMemory{{name}}Repository } from "{{memoryPath}}";
{{providerImports}}
export const {{token}}_REPOSITORY = new Token<{{name}}Repository>("{{name}}Repository");

function repository(config: ConfigService) {
  const driver = config.get("PERSISTENCE_DRIVER", "{{defaultDriver}}");
  switch ({{selector}}) {
    case "memory":
      return bind({{token}}_REPOSITORY, InMemory{{name}}Repository).singleton();
{{cases}}
    default:
      throw new Error("Unsupported PERSISTENCE_DRIVER for {{name}}");
  }
}

export function {{camel}}Providers(config: ConfigService) {
  return [
    repository(config),
{{useCaseBindings}}
  ];
}
