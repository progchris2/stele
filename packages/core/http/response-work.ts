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
