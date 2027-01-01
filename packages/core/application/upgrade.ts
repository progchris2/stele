import { HttpException } from "../http/http.exception";
import { Controller, type HttpContext } from "./components";
import type { GroupRouter } from "./router";
import type {
  SessionGrant,
  UpgradeHandshake,
  UpgradeOptions,
} from "./transport-contract";

type Admission = {
  path: string;
  origin: string | null;
  decision?: { response: Response; grant: SessionGrant };
};

// A network dispatch owns one admitted HTTP copy. Neither the request ID nor
// headers on a response are evidence that its controller accepted a session.
const admissions = new WeakMap<Request, Admission | undefined>();

export async function dispatchUpgrade(
  request: Request,
  dispatch: () => Promise<Response>,
) {
  if (admissions.has(request))
    throw new Error("Upgrade dispatch already in progress");
  const { headers } = request;
  const requested =
    request.method === "GET" &&
    headers.get("upgrade")?.toLowerCase() === "websocket" &&
    headers
      .get("connection")
      ?.split(",")
      .some((token) => token.trim().toLowerCase() === "upgrade");
  admissions.set(
    request,
    requested
      ? { path: new URL(request.url).pathname, origin: headers.get("origin") }
      : undefined,
  );
  try {
    const response = await dispatch();
    return { response, grant: takeUpgrade(request, response) };
  } finally {
    admissions.delete(request);
  }
}

export function revokeUpgrade(request: Request) {
  if (admissions.has(request)) admissions.set(request, undefined);
}

export function markUpgrade(
  request: Request,
  response: Response,
  grant: SessionGrant,
): void {
  const admission = admissions.get(request);
  if (!admission || admission.decision)
    throw new Error("Unexpected upgrade decision");
  admission.decision = { response, grant };
}

// Only Core's request ID and security wrappers may move the decision. In
// particular, transferring producer work across middleware never moves it.
export function copyUpgrade(
  request: Request,
  source: Response,
  target: Response,
): Response {
  const decision = admissions.get(request)?.decision;
  if (decision?.response === source) decision.response = target;
  return target;
}

export function takeUpgrade(
  request: Request,
  response: Response,
): SessionGrant | undefined {
  const admission = admissions.get(request);
  if (!admission) return undefined;
  const { decision } = admission;
  delete admission.decision;
  return decision?.response === response ? decision.grant : undefined;
}

function authenticated(grant: SessionGrant): SessionGrant {
  if (
    !grant ||
    !Object.hasOwn(grant, "principal") ||
    !Object.hasOwn(grant, "expiresAtMs")
  )
    throw HttpException.unauthorized();
  const { principal, expiresAtMs } = grant;
  if (
    !Number.isSafeInteger(expiresAtMs) ||
    expiresAtMs <= Date.now() ||
    !principal ||
    !Object.hasOwn(principal, "tenant") ||
    !Object.hasOwn(principal, "subject")
  )
    throw HttpException.unauthorized();
  const { tenant, subject } = principal;
  if (
    typeof tenant !== "string" ||
    !tenant.trim() ||
    typeof subject !== "string" ||
    !subject.trim()
  )
    throw HttpException.unauthorized();
  return Object.freeze({
    principal: Object.freeze({ tenant, subject }),
    expiresAtMs,
  });
}

export function registerUpgrade(
  group: GroupRouter,
  path: string,
  options: UpgradeOptions,
) {
  class UpgradeController extends Controller {
    static readonly inject = [options.handshake] as const;
    constructor(private readonly handshake: UpgradeHandshake) {
      super();
    }

    async negotiate(ctx: HttpContext) {
      const { request } = ctx;
      const admission = admissions.get(request);
      if (!admission || admission.path !== path)
        throw new HttpException({
          status: 426,
          code: "UPGRADE_REQUIRED",
          headers: { Upgrade: "websocket" },
        });
      const { origin } = admission;
      if (
        origin === null
          ? !options.allowMissingOrigin
          : !options.origins.includes(origin)
      )
        throw HttpException.forbidden();
      const grant = authenticated(await this.handshake.accept(ctx));
      const response = new Response(null, { status: 204 });
      markUpgrade(request, response, grant);
      return response;
    }
  }

  group.get(path, UpgradeController, "negotiate");
}
