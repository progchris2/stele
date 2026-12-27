import { Validator, type StandardSchemaV1 } from "stele-core";
import type { {{name}}Fields } from "{{entityPath}}";

const properties = {{properties}} as const;
const required = Object.keys(properties);

function matches(value: unknown): value is {{name}}Fields {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  if (Object.keys(value).length !== required.length) return false;
  return Object.entries(properties).every(([key, spec]) => {
    if (!Object.hasOwn(value, key)) return false;
    const field = (value as Record<string, unknown>)[key];
    if (typeof field !== spec.type) return false;
    if (typeof field === "string")
      return !field.includes("\0") && [...field].length <= 255;
    return typeof field !== "number" || Number.isFinite(field);
  });
}

const body: StandardSchemaV1<unknown, {{name}}Fields> = {
  "~standard": {
    version: 1, vendor: "{{kebab}}",
    jsonSchema: { input: () => ({ type: "object", properties, required, additionalProperties: false }) },
    validate(value) {
      return matches(value) ? { value } : { issues: [{ message: "Invalid {{name}} fields" }] };
    },
  },
};

export class {{name}}Input extends Validator {
  override readonly bodyRequired = true;
  readonly schemas = { body };
}

const query: StandardSchemaV1<unknown, { page: number; perPage: number }> = {
  "~standard": {
    version: 1, vendor: "{{kebab}}",
    jsonSchema: { input: () => ({
      type: "object",
      properties: {
        page: { type: "integer", minimum: 1, maximum: 1000000, default: 1 },
        perPage: { type: "integer", minimum: 1, maximum: 100, default: 20 },
      },
    }) },
    validate(input) {
      const positive = (v: unknown) =>
        typeof v === "string" && /^[1-9][0-9]*$/.test(v) ? Number(v) : NaN;
      const params = input as Record<string, unknown>;
      const page = positive(params.page ?? "1");
      const perPage = positive(params.perPage ?? "20");
      if (!(page <= 1000000 && perPage <= 100))
        return { issues: [{ message: "Invalid page or perPage" }] };
      return { value: { page, perPage } };
    },
  },
};

export class {{name}}PageInput extends Validator {
  readonly schemas = { query };
}
