import {
  operation,
  OperationError,
  OperationHandler,
  OperationPolicy,
  type Component,
  type Peer,
  type SessionGrant,
  type TransportHost,
} from "stele-core";
import { encodeResult, isIdentifier, isResultCode } from "./protocol";
import type { SendQueue } from "./send-queue";

export type GroupDecision = Readonly<{
  action: "join" | "receive";
  group: string;
}>;

export type GroupOptions<T> = {
  access: Component<OperationPolicy<GroupDecision>>;
  onOpen?(groups: LocalGroups<T>, signal: AbortSignal): void | Promise<void>;
};

export const decisionName = "stele.groups.authorize";

class Authorized extends OperationHandler<GroupDecision, boolean> {
  async handle() {
    return true;
  }
}

export function groupOperation(access: GroupOptions<unknown>["access"]) {
  if (
    typeof access !== "function" ||
    !(access.prototype instanceof OperationPolicy)
  )
    throw new TypeError("Expected a protected group policy");
  return operation<GroupDecision, boolean>({
    name: decisionName,
    access,
    handler: Authorized,
    parse(raw) {
      const { action, group } = raw as GroupDecision;
      if ((action !== "join" && action !== "receive") || !isIdentifier(group))
        throw new TypeError("Invalid group decision");
      return { action, group };
    },
  });
}

type Membership = { joined: boolean };
type Participant = SessionGrant & {
  peer: Peer;
  abort: AbortController;
  memberships: Map<string, Membership>;
  queue: SendQueue;
};
type Limits = { maxGroupsPerSession: number; maxResponseBytes: number };

/** A single run's authorized subscriptions. A membership is its own generation. */
export class LocalGroups<T> {
  constructor(
    private readonly host: TransportHost,
    private readonly sessions: ReadonlyMap<Peer, Participant>,
    private readonly current: (peer: Peer) => Participant | undefined,
    private readonly limits: Limits,
    private readonly fanout: number,
    private readonly track: <R>(task: Promise<R>) => Promise<R>,
  ) {}

  join(peer: Peer, group: string, correlationId?: string): Promise<void> {
    return this.track(this.admit(peer, group, correlationId));
  }

  private async admit(peer: Peer, group: string, correlationId?: string) {
    if (!isIdentifier(group)) throw new OperationError("invalid");
    const session = this.current(peer);
    if (!session) throw new OperationError("cancelled");
    const { memberships } = session;
    if (
      !memberships.has(group) &&
      memberships.size >= this.limits.maxGroupsPerSession
    )
      throw new OperationError("overloaded");
    const membership = { joined: false };
    memberships.set(group, membership);
    try {
      await this.authorize(session, { action: "join", group }, correlationId);
      if (
        this.current(peer) !== session ||
        memberships.get(group) !== membership
      )
        throw new OperationError("cancelled");
      membership.joined = true;
    } catch (error) {
      if (memberships.get(group) === membership) memberships.delete(group);
      throw error;
    }
  }

  leave(peer: Peer, group: string): void {
    this.sessions.get(peer)?.memberships.delete(group);
  }

  /** Called by the application after it authorizes the publisher.
   * Counts admissions, including frames that still require a check at drain.
   */
  publish(tenant: string, group: string, data: T): Promise<number> {
    return this.track(this.broadcast(tenant, group, data));
  }

  private async broadcast(tenant: string, group: string, data: T) {
    if (!isIdentifier(group)) throw new OperationError("invalid");
    const frame = encodeResult({ v: 1, type: "event", group, data });
    if (Buffer.byteLength(frame) > this.limits.maxResponseBytes)
      throw new RangeError("WebSocket event exceeds maxResponseBytes");

    const recipients: [Participant, Membership][] = [];
    for (const session of this.sessions.values()) {
      if (session.principal.tenant !== tenant) continue;
      const membership = session.memberships.get(group);
      if (membership?.joined) recipients.push([session, membership]);
    }

    // Limit this broadcast's concurrent checks, leaving room for its caller.
    let admitted = 0;
    for (let i = 0; i < recipients.length; i += this.fanout) {
      const results = await Promise.all(
        recipients
          .slice(i, i + this.fanout)
          .map(([session, membership]) =>
            this.deliver(session, membership, group, frame),
          ),
      );
      admitted += results.filter(Boolean).length;
    }
    return admitted;
  }

  private async deliver(
    session: Participant,
    membership: Membership,
    group: string,
    frame: string,
  ) {
    const current = () =>
      this.current(session.peer) === session &&
      session.memberships.get(group) === membership;
    const authorize = async () => {
      try {
        await this.authorize(session, { action: "receive", group });
        return true;
      } catch (error) {
        const code =
          error instanceof OperationError && isResultCode(error.code)
            ? error.code
            : "internal";
        if (code === "denied" && current()) this.leave(session.peer, group);
        if (this.host.sessionMetrics) {
          if (code === "internal") this.host.sessionMetrics.errors++;
          else this.host.sessionMetrics.rejected++;
        }
        return false;
      }
    };
    if (!current() || !(await authorize()) || !current()) return false;
    session.queue.write(frame, { delivery: { current, authorize } });
    return current();
  }

  private async authorize(
    session: Participant,
    input: GroupDecision,
    correlationId?: string,
  ) {
    const allowed = await this.host.dispatch(decisionName, input, {
      principal: session.principal,
      signal: session.abort.signal,
      deadlineMs: session.expiresAtMs,
      ...(correlationId !== undefined && { correlationId }),
    });
    if (allowed !== true) throw new OperationError("denied");
  }
}
