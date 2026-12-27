import type { ApiResponse, Handler, RouteContext } from "../router/definitions";
import { bufferedSize, canReadNativeJson, hasJsonMediaType } from "./request-body";
import { HttpException } from "./http.exception";

const DEFAULT_MAX_BODY_BYTES = 16_384;
const utf8 = new TextDecoder("utf-8", { fatal: true });

export namespace StandardSchemaV1 {
  export interface Props<Input, Output> {
    readonly version: 1;
    readonly vendor: string;
    readonly jsonSchema?: {
      input(options: {target: "draft-2020-12"}): Record<string, unknown>;
    } | undefined;
    readonly validate: (
      value: unknown,
    ) => Result<Output> | Promise<Result<Output>>;
    readonly types?: Types<Input, Output> | undefined;
  }

  export interface Types<Input, Output> {
    readonly input: Input;
    readonly output: Output;
  }

  export interface Result<Output> {
    readonly value?: Output | undefined;
    readonly issues?: ReadonlyArray<Issue> | undefined;
  }

  export interface Issue {
    readonly message: string;
    readonly path?: ReadonlyArray<PropertyKey | PathSegment> | undefined;
  }

  export interface PathSegment {
    readonly key: PropertyKey;
  }
}

/** Minimal structural Standard Schema V1 contract; no schema package is required. */
export interface StandardSchemaV1<Input = unknown, Output = Input> {
  readonly "~standard": StandardSchemaV1.Props<Input, Output>;
}

export type ValidationSchemas = Readonly<{
  body?: StandardSchemaV1;
  query?: StandardSchemaV1;
  params?: StandardSchemaV1;
  headers?: StandardSchemaV1;
}>;

export type StandardSchemaOutput<Schema> =
  Schema extends StandardSchemaV1<unknown, infer Output> ? Output : never;

export type ValidatedInputs<Schemas extends ValidationSchemas> = {
  readonly [Key in keyof Schemas]: StandardSchemaOutput<Schemas[Key]>;
};

export type ValidatedRouteContext<Schemas extends ValidationSchemas> = RouteContext &
  Readonly<{ validated: ValidatedInputs<Schemas> }>;

export type ValidatedHandler<Schemas extends ValidationSchemas> = (
  request: Request,
  context: ValidatedRouteContext<Schemas>,
) => ApiResponse;

/**
 * Adds Standard Schema validation at the route-handler boundary.
 * Only a configured body schema consumes the request body.
 */
export function withValidation<const Schemas extends ValidationSchemas>(
  schemas: Schemas,
  handler: ValidatedHandler<Schemas>,
): Handler {
  return async (request, context) => {
    const validated = await validateInputs(schemas, request, context);
    return handler(request, {
      ...context,
      validated: validated as ValidatedInputs<Schemas>,
    });
  };
}

export async function validateInputs(
  schemas: ValidationSchemas,
  request: Request,
  context: RouteContext,
  bodyRequired = false,
  maxBodyBytes = DEFAULT_MAX_BODY_BYTES,
) {
  const validated: Partial<Record<keyof ValidationSchemas, unknown>> = {};

  if (schemas.body) {
    const input = await readJsonBody(request, maxBodyBytes);
    if (bodyRequired && input === undefined) {
      throw new HttpException({
        status: 400,
        code: "VALIDATION_ERROR",
        detail: "Request validation failed.",
      });
    }
    validated.body = await validateSchema(schemas.body, input);
  }
  if (schemas.query) {
    validated.query = await validateSchema(schemas.query, queryRecord(context.query));
  }
  if (schemas.params) {
    validated.params = await validateSchema(schemas.params, context.params);
  }
  if (schemas.headers) {
    validated.headers = await validateSchema(schemas.headers, headerRecord(request.headers));
  }
  return validated;
}

/** Alias for `withValidation`. */
export const validated = withValidation;

async function validateSchema<Output>(
  schema: StandardSchemaV1<unknown, Output>,
  input: unknown,
): Promise<Output> {
  const result: unknown = await schema["~standard"].validate(input);
  if (!isObject(result)) {
    throw new TypeError("Standard Schema validation returned an invalid result");
  }
  const hasValue = Object.hasOwn(result, "value");
  const hasIssues = Object.hasOwn(result, "issues");
  if (hasIssues && Array.isArray(result.issues) && result.issues.length > 0) {
    throw new HttpException({
      status: 400,
      code: "VALIDATION_ERROR",
      detail: "Request validation failed.",
    });
  }
  if (hasValue && (!hasIssues || result.issues === undefined)) {
    return result.value as Output;
  }
  throw new TypeError("Standard Schema validation returned an invalid result");
}

async function readJsonBody(
  request: Request,
  maxBodyBytes = DEFAULT_MAX_BODY_BYTES,
): Promise<unknown> {
  if (canReadNativeJson(request, maxBodyBytes)) {
    try {
      return await request.json();
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      throw invalidJson();
    }
  }
  const bytes = await readBoundedBody(request, maxBodyBytes);
  if (bytes.byteLength === 0) return undefined;

  if (!hasJsonMediaType(request)) {
    throw new HttpException({
      status: 415,
      code: "UNSUPPORTED_MEDIA_TYPE",
      detail: "A JSON request body is required.",
    });
  }

  try {
    return JSON.parse(utf8.decode(bytes));
  } catch {
    throw invalidJson();
  }
}

function invalidJson() {
  return new HttpException({
    status: 400,
    code: "INVALID_JSON",
    detail: "The request body is not valid JSON.",
  });
}

async function readBoundedBody(
  request: Request,
  maxBodyBytes = DEFAULT_MAX_BODY_BYTES,
): Promise<Uint8Array> {
  // Only transport-owned, fully measured bodies can bypass the stream reader.
  // Never infer that a body is bounded from a client-supplied Content-Length.
  if (bufferedSize(request) !== undefined && !request.bodyUsed) {
    const bytes = await request.bytes();
    if (bytes.byteLength > maxBodyBytes) throw validationLimitExceeded();
    return bytes;
  }
  if (!request.body) return new Uint8Array();

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > maxBodyBytes) {
        void reader.cancel().catch(() => undefined);
        throw validationLimitExceeded();
      }
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }

  if (chunks.length === 1) return chunks[0]!;
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function validationLimitExceeded() {
  return HttpException.payloadTooLarge({
    code: "PAYLOAD_TOO_LARGE",
    detail: "The request body exceeds the validation limit.",
  });
}

function queryRecord(query: URLSearchParams): Record<string, string | string[]> {
  const result: Record<string, string | string[]> = Object.create(null);
  for (const [key, value] of query) {
    if (!Object.hasOwn(result, key)) {
      result[key] = value;
      continue;
    }
    const existing = result[key];
    if (typeof existing === "string") result[key] = [existing, value];
    else existing?.push(value);
  }
  return result;
}

function headerRecord(headers: Headers): Record<string, string> {
  const result: Record<string, string> = Object.create(null);
  for (const [name, value] of headers) result[name.toLowerCase()] = value;
  return result;
}

function isObject(value: unknown): value is Record<PropertyKey, unknown> {
  return typeof value === "object" && value !== null;
}
