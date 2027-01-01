import { HttpException } from "../http/http.exception";
import { Controller, type HttpContext } from "./components";
import type { GroupRouter } from "./router";
import type {
  Peer,
  SessionGrant,
  UpgradeAdapter,
  UpgradeHandshake,
  UpgradeOptions,
} from "./transport-contract";

export type UpgradeSession = {
  adapter: UpgradeAdapter;
  grant: SessionGrant;
  peer?: Peer;
};

/** Per listener. Only this record crosses the native upgrade boundary. */
export class UpgradeConnections {
  private readonly sessions = new Set<UpgradeSession>();

  constructor(
    private readonly accepting: () => boolean,
    private readonly reportFailure: () => void,
  ) {}

  get size() {
    return this.sessions.size;
  }

  handoff(
    server: Bun.Server<UpgradeSession>,
    request: Request,
    signal: AbortSignal,
    adapter: UpgradeAdapter,
    grant: SessionGrant,
    headers: Headers,
  ): number {
    if (signal.aborted || !this.accepting()) return 503;
    if (grant.expiresAtMs <= Date.now()) return 401;
    if (this.invoke(() => adapter.tryReserve()) !== true) return 503;
    const session: UpgradeSession = { adapter, grant };
    this.sessions.add(session);
    let upgraded = false;
    try {
      // Reserving runs adapter code, which may itself initiate withdrawal.
      if (signal.aborted || !this.accepting()) return 503;
      if (grant.expiresAtMs <= Date.now()) return 401;
      upgraded = server.upgrade(request, { data: session, headers });
      return upgraded ? 101 : 400;
    } finally {
      if (!upgraded) this.release(session, 1006);
    }
  }

  // Bun can call open and close synchronously inside upgrade(). Keep the
  // adapter callbacks local to the peer, never turn their errors into HTTP.
  readonly handler: Bun.WebSocketHandler<UpgradeSession> = {
    open: (socket) => {
      const session = socket.data;
      if (!this.sessions.has(session)) return socket.terminate();
      const peer: Peer = {
        send: (frame) => socket.send(frame),
        close: (code) => socket.close(code),
        terminate: () => socket.terminate(),
      };
      session.peer = peer;
      this.deliver(session, () => session.adapter.open(peer, session.grant));
    },
    message: ({ data }, frame) => {
      this.deliver(data, (peer) => data.adapter.message(peer, frame));
    },
    drain: ({ data }) => {
      this.deliver(data, (peer) => data.adapter.drain(peer));
    },
    close: ({ data }, code) => this.release(data, code),
  };

  private deliver(session: UpgradeSession, callback: (peer: Peer) => void) {
    const { peer } = session;
    if (!peer || !this.sessions.has(session)) return;
    if (!this.accepting()) return peer.close(1001);
    this.invoke(() => callback(peer), session);
  }

  private invoke(callback: () => unknown, active?: UpgradeSession) {
    try {
      const value = callback();
      // TypeScript permits async implementations of void methods. Observe
      // accidental rejections without delaying a close or granting capacity.
      if (value !== undefined && typeof value !== "boolean")
        void Promise.resolve(value).catch(() => this.failed(active));
      return value;
    } catch {
      this.failed(active);
      return undefined;
    }
  }

  private failed(active?: UpgradeSession) {
    if (active && this.sessions.has(active)) active.peer?.close(1011);
    try {
      this.reportFailure();
    } catch {
      // A diagnostic failure must not escape a native callback or rejection handler.
    }
  }

  private release(session: UpgradeSession, code: number) {
    if (!this.sessions.delete(session)) return;
    const { adapter, peer } = session;
    if (peer) this.invoke(() => adapter.close(peer, code));
    this.invoke(() => adapter.releaseReservation());
  }

  withdraw() {
    for (const session of this.sessions) session.peer?.close(1001);
  }

  terminate() {
    for (const session of this.sessions) {
      session.peer?.terminate();
      this.release(session, 1006);
    }
  }
}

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
