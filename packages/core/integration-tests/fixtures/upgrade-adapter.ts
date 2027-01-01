import {
  HttpContext,
  HttpException,
  UpgradeHandshake,
  type Peer,
  type SessionGrant,
  type TransportDefinition,
  type UpgradeAdapter,
} from "../../index";

export function upgradeAdapter(
  name: string,
  hooks: {
    authenticate?(context: HttpContext): Promise<void>;
    reserve?(): void;
    open?(): void;
    close?(): void;
    cleanup?(): Promise<void>;
  } = {},
) {
  const events = {
    handshakes: 0,
    stopped: 0,
    reserved: 0,
    released: 0,
    opened: 0,
    frames: 0,
    closed: [] as number[],
    grants: [] as SessionGrant[],
    peers: [] as Peer[],
  };

  class Authenticate extends UpgradeHandshake {
    static readonly inject = [HttpContext] as const;
    constructor(private readonly request: HttpContext) {
      super();
    }
    async accept() {
      events.handshakes++;
      if (this.request.query.has("unauthorized"))
        throw HttpException.unauthorized();
      await hooks.authenticate?.(this.request);
      return {
        principal: { subject: "alice", tenant: name },
        expiresAtMs: Date.now() + 60_000,
      };
    }
    override async stop() {
      events.stopped++;
    }
  }

  const definition: TransportDefinition = {
    name,
    manifest: { name, version: "1.0.0", coreRange: "*" },
    endpoint: {
      kind: "http",
      path: "/" + name,
      upgrade: {
        handshake: Authenticate,
        origins: [],
        allowMissingOrigin: true,
      },
    },
    operations: [],
    create() {
      let occupied = false;
      const upgrade: UpgradeAdapter = {
        tryReserve() {
          if (occupied) return false;
          hooks.reserve?.();
          occupied = true;
          events.reserved++;
          return true;
        },
        releaseReservation() {
          occupied = false;
          events.released++;
        },
        open(peer, grant) {
          events.opened++;
          events.peers.push(peer);
          events.grants.push(grant);
          hooks.open?.();
        },
        message(peer, frame) {
          events.frames++;
          peer.send(typeof frame === "string" ? frame : String(frame[0]));
        },
        drain() {},
        close(_peer, code) {
          events.closed.push(code);
          hooks.close?.();
        },
      };
      return {
        upgrade,
        async open() {},
        // Deliberately rely on the shared listener to close its sockets.
        withdraw() {},
        async close() {
          await hooks.cleanup?.();
        },
        hasPendingWork: () => occupied,
      };
    },
  };
  return { definition, events };
}
