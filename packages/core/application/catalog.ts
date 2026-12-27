import type { StandardSchemaV1, ValidationSchemas } from "../http/validation";

export type OperationInfo = Readonly<{
  summary?: string;
  tags?: readonly string[];
  /** HTTP status to response description. No response type is inferred. */
  responses?: Readonly<Record<number, string>>;
  /** When present, the generated OpenAPI operation includes a JSON Schema on the response object. */
  responseSchema?: StandardSchemaV1;
}>;

export type RouteInfo = Readonly<{
  method: string;
  path: string;
  controller: string;
  action: string;
  middleware: readonly string[];
  guards: readonly string[];
  validated: readonly string[];
  maxBodyBytes?: number;
}>;

export type ApiInfo = Readonly<{ title: string; version: string }>;
export type SecuritySchemeObject = {
  type: string;
  scheme?: string;
  bearerFormat?: string;
  flows?: unknown;
  in?: string;
  name?: string;
};
type Schema = Record<string, unknown>;
type Parameter = {
  name: string;
  in: "path" | "query" | "header";
  required: boolean;
  schema: Schema;
};
type Operation = {
  parameters: Parameter[];
  responses: Record<string, { description: string; content?: { "application/json": { schema: Schema } } }>;
  summary?: string;
  tags?: string[];
  security?: Array<Record<string, string[]>>;
  requestBody?: {
    required?: boolean;
    content: { "application/json": { schema: Schema } };
  };
  "x-stele-wildcard"?: string;
  "x-stele-validation"?: readonly string[];
};
export type OpenApiDocument = {
  openapi: "3.1.1";
  info: ApiInfo;
  paths: Record<string, Record<string, Operation>>;
  components?: {
    securitySchemes?: Record<string, SecuritySchemeObject>;
  };
};

export type Registration = {
  info: RouteInfo;
  docs: OperationInfo;
  schemas?: ValidationSchemas;
  bodyRequired?: boolean;
};

function isRecord(value: unknown): value is Schema {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function inputOf(schema?: StandardSchemaV1): Schema {
  const converter = schema?.["~standard"].jsonSchema;
  if (!converter) return {};
  const input = structuredClone(converter.input({ target: "draft-2020-12" }));
  if (!isRecord(input)) throw new TypeError("Expected an object JSON Schema");
  // Fragment references in a standalone schema cannot be copied into an
  // OpenAPI document: the root would become the whole API document.
  JSON.stringify(input, (key, value) => {
    if (key === "$ref" || key === "$dynamicRef")
      throw new Error("OpenAPI requires inline input schemas");
    return value;
  });
  return input;
}

function variants(path: string) {
  let paths: string[][] = [[]];
  for (const raw of path.split("/").filter(Boolean)) {
    const optional = raw.endsWith("?") || raw.startsWith("*");
    const segment = raw.replace(/\?$/, "");
    if (optional && paths.length >= 32)
      throw new RangeError("OpenAPI path expansion exceeds 32 variants");
    const included = paths.map((parts) => [...parts, segment]);
    paths = optional ? [...paths, ...included] : included;
  }
  return paths;
}

function property(schema: Schema, name: string): Schema {
  const fields = schema.properties;
  if (!isRecord(fields) || !Object.hasOwn(fields, name))
    return { type: "string" };
  const value = fields[name];
  if (!isRecord(value))
    throw new Error("OpenAPI requires object parameter schemas");
  return value;
}

function describe(entry: Registration, parts: string[], securitySchemes?: Record<string, SecuritySchemeObject>) {
  const { docs, schemas } = entry;
  const operation: Operation = { parameters: [], responses: {} };
  if (docs.summary) operation.summary = docs.summary;
  if (docs.tags) operation.tags = [...docs.tags];
  const responseSchema = docs.responseSchema ? inputOf(docs.responseSchema) : undefined;
  for (const [status, description] of Object.entries(docs.responses ?? {})) {
    if (
      !/^[1-5]\d\d$/.test(status) ||
      typeof description !== "string" ||
      !description.trim()
    ) {
      throw new TypeError("Invalid response description for " + status);
    }
    operation.responses[status] = responseSchema
      ? { description, content: { "application/json": { schema: responseSchema } } }
      : { description };
  }
  if (!Object.keys(operation.responses).length) {
    operation.responses.default = responseSchema
      ? { description: "Application response", content: { "application/json": { schema: responseSchema } } }
      : { description: "Application response" };
  }
  if (securitySchemes) {
    const schemes = entry.info.guards.filter((name) =>
      Object.hasOwn(securitySchemes, name),
    );
    if (schemes.length && schemes.length !== entry.info.guards.length) {
      const missing = entry.info.guards.filter((name) => !Object.hasOwn(securitySchemes, name));
      throw new TypeError("Missing security schemes for " + entry.info.path + ": " + missing.join(", "));
    }
    // OpenAPI combines schemes in one object with AND, just like router guards.
    if (schemes.length)
      operation.security = [Object.fromEntries(schemes.map((name) => [name, []]))];
  }
  if (entry.info.validated.length)
    operation["x-stele-validation"] = entry.info.validated;
  if (schemas?.body)
    operation.requestBody = {
      ...(entry.bodyRequired ? { required: true } : {}),
      content: { "application/json": { schema: inputOf(schemas.body) } },
    };

  const params = inputOf(schemas?.params);
  const path =
    "/" +
    parts
      .map((part) => {
        if (!part.startsWith(":") && !part.startsWith("*")) return part;
        const name = part.slice(1);
        if (part.startsWith("*")) operation["x-stele-wildcard"] = name;
        operation.parameters.push({
          name,
          in: "path",
          required: true,
          schema: property(params, name),
        });
        return "{" + name + "}";
      })
      .join("/");
  for (const kind of ["query", "headers"] as const) {
    const schema = inputOf(schemas?.[kind]);
    if (!isRecord(schema.properties)) continue;
    for (const name of Object.keys(schema.properties)) {
      if (
        kind === "headers" &&
        /^(accept|content-type|authorization)$/i.test(name)
      )
        continue;
      operation.parameters.push({
        name,
        in: kind === "headers" ? "header" : "query",
        required:
          Array.isArray(schema.required) && schema.required.includes(name),
        schema: property(schema, name),
      });
    }
  }
  return { path, operation };
}

export class RouteCatalog {
  readonly routes: readonly RouteInfo[];
  readonly #entries: readonly Registration[];

  constructor(entries: readonly Registration[]) {
    this.#entries = entries;
    this.routes = Object.freeze(entries.map((entry) => entry.info));
  }

  openApi(info: ApiInfo, options?: { securitySchemes?: Record<string, SecuritySchemeObject> }): OpenApiDocument {
    if (!info.title.trim() || !info.version.trim())
      throw new TypeError("Expected API title and version");
    const { securitySchemes } = options ?? {};
    const paths: OpenApiDocument["paths"] = Object.create(null);
    const templates = new Map<string, string>();
    for (const entry of this.#entries) {
      for (const parts of variants(entry.info.path)) {
        const { path, operation } = describe(entry, parts, securitySchemes);
        const method = entry.info.method.toLowerCase();
        const key = path.replace(/\{[^}]+\}/g, "{}");
        const other = templates.get(key);
        if ((other && other !== path) || paths[path]?.[method]) {
          throw new Error("Ambiguous OpenAPI route " + method + " " + path);
        }
        templates.set(key, path);
        (paths[path] ??= {})[method] = operation;
      }
    }
    const doc: OpenApiDocument = {
      openapi: "3.1.1",
      info: { title: info.title, version: info.version },
      paths,
    };
    if (securitySchemes) {
      doc.components = { securitySchemes };
    }
    return doc;
  }
}
