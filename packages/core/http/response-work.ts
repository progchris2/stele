/**
 * Only private JSON and 204 results can go directly to Bun. Native responses
 * and results exposed to middleware may have shared headers or producer work.
 * Never infer ownership from Content-Length or by touching the lazy body.
 */
export class BufferedResponse {
  private static readonly owners = new WeakMap<Response, Request>();

  // Bind the template to the exact request and the serialized JSON response.
  // Never reuse a response's mutable Headers as another response's template.
  private static readonly templates = new WeakMap<Request | Response, ResponseInit>();

  static prepare(request: Request, init: ResponseInit): void {
    this.templates.set(request, init);
  }

  static expose(response: Response): void {
    this.templates.delete(response);
  }

  static prepared(response: Response, init: ResponseInit): boolean {
    return this.templates.get(response) === init;
  }

  static encode(value: unknown, owner?: Request): Response {
    if (value instanceof Response) return value;
    // Direct delivery would make Bun infer a new Content-Type for plain
    // strings on the wire and diverge from HEAD and in-memory responses.
    if (typeof value === "string") return new Response(value);
    const init = owner && value !== undefined ? this.templates.get(owner) : undefined;
    const response =
      value === undefined
        ? new Response(null, { status: 204 })
        : Response.json(value, init);
    if (init) this.templates.set(response, init);
    if (owner && owner.method !== "HEAD") this.owners.set(response, owner);
    return response;
  }

  static owns(request: Request, response: Response): boolean {
    return this.owners.get(response) === request;
  }

  static release(request: Request, response: Response): boolean {
    return this.owns(request, response) && this.owners.delete(response);
  }
}

type ResponseWork = { pending: Promise<void> };
const workByResponse = new WeakMap<object, ResponseWork>();

function metadata(response: Response): ResponseWork | undefined {
  return (response.body ? workByResponse.get(response.body) : undefined) ?? workByResponse.get(response);
}

export function getResponseWork(response: Response): Promise<void> | undefined {
  return metadata(response)?.pending;
}

/**
 * Declare producer work before returning the response to the kernel. Settlement
 * (including rejection), not body cancellation, ends the declared lifetime.
 * Register every producer task; undeclared work cannot be detected.
 */
export function trackResponseWork(response: Response, work: Promise<unknown>): Response {
  const entry = metadata(response) ?? { pending: Promise.resolve() };
  entry.pending = Promise.allSettled([entry.pending, work]).then(() => undefined);
  workByResponse.set(response, entry);
  if (response.body) workByResponse.set(response.body, entry);
  return response;
}

export function transferResponseWork(source: Response, target: Response): Response {
  const entry = metadata(source);
  if (entry) {
    const existing = metadata(target);
    if (existing && existing !== entry) {
      entry.pending = Promise.allSettled([entry.pending, existing.pending]).then(() => undefined);
    }
    workByResponse.set(target, entry);
    if (target.body) workByResponse.set(target.body, entry);
  }
  return target;
}

/** HEAD suppresses the bytes, but owns both cancellation and producer work. */
export function withoutResponseBody(response: Response): Response {
  if (!response.body) return response;
  const empty = transferResponseWork(response, new Response(null, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  }));
  return trackResponseWork(empty, response.body.cancel());
}
