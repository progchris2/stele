import type { StandardSchemaV1, ValidationSchemas } from "../http/validation";

export type OperationInfo = Readonly<{
  summary?: string;
  tags?: readonly string[];
  /** HTTP status to response description. No response type is inferred. */
  responses?: Readonly<Record<number, string>>;
}>;

export type RouteInfo = Readonly<{
  method: string;
  path: string;
  controller: string;
  action: string;
  middleware: readonly string[];
  guards: readonly string[];
  validated: readonly string[];
}>;

export type ApiInfo = Readonly<{ title: string; version: string }>;
type Schema = Record<string, unknown>;
type Parameter = {
  name: string;
  in: "path" | "query" | "header";
  required: boolean;
  schema: Schema;
};
type Operation = {
  parameters: Parameter[];
  responses: Record<string, { description: string }>;
  summary?: string;
  tags?: string[];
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

function describe(entry: Registration, parts: string[]) {
  const { docs, schemas } = entry;
  const operation: Operation = { parameters: [], responses: {} };
  if (docs.summary) operation.summary = docs.summary;
  if (docs.tags) operation.tags = [...docs.tags];
  for (const [status, description] of Object.entries(docs.responses ?? {})) {
    if (
      !/^[1-5]\d\d$/.test(status) ||
      typeof description !== "string" ||
      !description.trim()
    ) {
      throw new TypeError("Invalid response description for " + status);
    }
    operation.responses[status] = { description };
  }
  if (!Object.keys(operation.responses).length) {
    operation.responses.default = { description: "Application response" };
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

  openApi(info: ApiInfo): OpenApiDocument {
    if (!info.title.trim() || !info.version.trim())
      throw new TypeError("Expected API title and version");
    const paths: OpenApiDocument["paths"] = Object.create(null);
    const templates = new Map<string, string>();
    for (const entry of this.#entries) {
      for (const parts of variants(entry.info.path)) {
        const { path, operation } = describe(entry, parts);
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
    return {
      openapi: "3.1.1",
      info: { title: info.title, version: info.version },
      paths,
    };
  }
}
