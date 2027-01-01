import { OperationError, type SessionGrant } from "stele-core";
import type { TcpServer } from "./adapter";
import type { CallFrame, RequestFrame, ResultFrame } from "./protocol";
import { TcpWriter } from "./writer";

type State = "tls" | "hello" | "auth" | "sending" | "ready" | "closed";
type Timer = ReturnType<typeof setTimeout>;
type Failure = "error" | "slow" | "rejected";

function snapshot(grant: SessionGrant): SessionGrant {
  if (
    !grant ||
    !Object.hasOwn(grant, "principal") ||
    !Object.hasOwn(grant, "expiresAtMs")
  )
    throw new TypeError("Invalid TCP grant");
  const { principal, expiresAtMs } = grant;
  if (
    !Number.isSafeInteger(expiresAtMs) ||
    expiresAtMs <= Date.now() ||
    !principal ||
    !Object.hasOwn(principal, "tenant") ||
    !Object.hasOwn(principal, "subject")
  )
    throw new TypeError("Invalid TCP grant");
  const { tenant, subject } = principal;
  if (
    typeof tenant !== "string" ||
    !tenant.trim() ||
    typeof subject !== "string" ||
    !subject.trim()
  )
    throw new TypeError("Invalid TCP principal");
  return { principal: Object.freeze({ tenant, subject }), expiresAtMs };
}

export class TcpConnection {
  private state: State;
  private withdrawn = false;
  private readonly decoder;
  private readonly writer;
  private readonly metrics;
  private readonly calls = new Map<string, AbortController>();
  private readonly authentication = new AbortController();
  private grant?: SessionGrant;
  private timer: Timer | undefined;
  private expiration: Timer | undefined;
  private partial: Timer | undefined;
  private deadline = 0;
  private frameDeadline = 0;

  constructor(
    private readonly socket: Bun.Socket<TcpConnection | undefined>,
    private readonly server: TcpServer,
    private readonly detach: () => void,
  ) {
    const { settings, host } = server;
    this.state = settings.tls ? "tls" : "hello";
    this.metrics = host.sessionMetrics;
    this.decoder = settings.protocol.request.decoder();
    this.writer = new TcpWriter(
      socket,
      settings,
      (reason) => this.close(reason),
      this.metrics,
    );
    this.arm(settings.helloTimeoutMs);
  }

  handshake(success: boolean) {
    if (this.state !== "tls") return;
    if (success) this.state = "hello";
    else this.close("rejected");
  }

  receive(chunk: Uint8Array) {
    if (this.state === "closed" || this.flushing) return;
    const now = Date.now();
    if (now >= this.deadline) return this.timeout();
    if (this.partial && now >= this.frameDeadline) return this.close("error");
    try {
      this.decoder.push(chunk, (frame) => {
        clearTimeout(this.partial);
        this.partial = undefined;
        this.route(frame);
        if (this.state === "closed") throw new Error("TCP peer closed");
      });
      if (this.decoder.pending && !this.partial) {
        const { frameTimeoutMs } = this.server.settings;
        this.frameDeadline = Date.now() + frameTimeoutMs;
        this.partial = setTimeout(() => this.close("error"), frameTimeoutMs);
      }
    } catch {
      this.close("error");
    }
  }

  private route(frame: RequestFrame) {
    const { settings } = this.server;
    if (frame.type === "hello" && this.state === "hello") {
      if (!this.server.accepting()) return this.close("rejected");
      this.state = "auth";
      this.arm(settings.authTimeoutMs);
      if (!this.server.start("auth", () => this.login(frame.credential)))
        this.close("rejected");
      return;
    }
    if (frame.type === "hello" || this.state !== "ready")
      return this.close("error");
    if (!this.current()) return;
    const accepting = this.server.accepting();
    if (accepting) this.arm(settings.idleTimeoutMs);
    if (frame.type === "cancel") {
      this.calls.get(frame.id)?.abort();
      return;
    }
    const { id } = frame;
    if (this.calls.has(id) || this.writer.has(id)) return this.close("error");
    const controller = new AbortController();
    if (
      !accepting ||
      !this.server.start("call", () => this.dispatch(frame, controller))
    ) {
      if (this.metrics) this.metrics.rejected++;
      this.reply({
        v: 1,
        type: "result",
        id,
        ok: false,
        code: accepting ? "overloaded" : "unavailable",
      });
      return;
    }
    this.calls.set(id, controller);
  }

  private async login(credential?: string) {
    if (!this.admitting()) return this.close("rejected");
    const { authenticate, protocol } = this.server.settings;
    try {
      if (authenticate !== "public") {
        if (!credential) return this.close("rejected");
        const grant = await authenticate(
          credential,
          this.authentication.signal,
        );
        if (!this.admitting()) return this.close("rejected");
        this.grant = snapshot(grant);
      }
    } catch {
      return this.close("rejected");
    }
    try {
      const ready = protocol.response.encode({ v: 1, type: "ready" });
      if (!this.admitting() || !this.current()) return this.close("rejected");
      this.state = "sending";
      this.scheduleExpiry();
      this.writer.enqueue(ready);
      this.sentReady();
    } catch {
      this.close("error");
    }
  }

  private admitting() {
    return (
      this.state === "auth" &&
      this.server.accepting() &&
      Date.now() < this.deadline
    );
  }

  private sentReady() {
    if (this.state !== "sending" || this.writer.pending) return;
    this.state = "ready";
    this.arm(this.server.settings.idleTimeoutMs);
  }

  private current(): boolean {
    if (this.state === "closed") return false;
    if (!this.grant || this.grant.expiresAtMs > Date.now()) return true;
    this.close("rejected");
    return false;
  }

  private scheduleExpiry() {
    if (!this.grant || !this.current()) return;
    const delay = Math.min(this.grant.expiresAtMs - Date.now(), 2_147_483_647);
    this.expiration = setTimeout(() => this.scheduleExpiry(), delay);
  }

  private arm(ms: number) {
    clearTimeout(this.timer);
    this.deadline = Date.now() + ms;
    this.timer = setTimeout(() => this.timeout(), ms);
  }

  private timeout() {
    this.close(this.state === "ready" ? undefined : "rejected");
  }

  private async dispatch(frame: CallFrame, controller: AbortController) {
    const { id, operation, input, commandId } = frame;
    try {
      if (!this.current()) return;
      const deadlineMs = Math.min(
        Date.now() + this.server.settings.timeoutMs,
        this.grant?.expiresAtMs ?? Infinity,
        frame.deadlineMs ?? Infinity,
      );
      const value = await this.server.host.dispatch(operation, input, {
        correlationId: id,
        signal: controller.signal,
        deadlineMs,
        ...(this.grant && {
          principal: this.grant.principal,
          ...(commandId !== undefined && { commandId }),
        }),
      });
      this.reply({
        v: 1,
        type: "result",
        id,
        ok: true,
        value: value === undefined ? null : value,
      });
    } catch (error) {
      const code = error instanceof OperationError ? error.code : "internal";
      this.reply({ v: 1, type: "result", id, ok: false, code });
    } finally {
      this.calls.delete(id);
      this.finishWithdrawal();
    }
  }

  private reply(frame: ResultFrame) {
    if (!this.current()) return;
    const { response } = this.server.settings.protocol;
    try {
      const bytes = response.encode(frame);
      if (this.current()) this.writer.enqueue(bytes, { id: frame.id });
    } catch {
      if (frame.ok)
        this.reply({
          v: 1,
          type: "result",
          id: frame.id,
          ok: false,
          code: "internal",
        });
      else this.close("error");
    }
  }

  drain() {
    if (!this.current()) return;
    this.writer.drain();
    if (this.flushing && !this.writer.pending) return this.close();
    this.sentReady();
  }

  end() {
    try {
      this.decoder.finish();
      this.close();
    } catch {
      this.close("error");
    }
  }

  withdraw() {
    if (this.withdrawn) return;
    if (this.state !== "ready") return this.close();
    this.withdrawn = true;
    // Keep reading cancel until the last reply, even if the idle timer expires.
    clearTimeout(this.timer);
    this.deadline = Infinity;
    this.finishWithdrawal();
  }

  private get flushing() {
    return this.withdrawn && this.calls.size === 0;
  }

  private finishWithdrawal() {
    if (!this.flushing) return;
    if (!this.writer.pending) return this.close();
    // Core may still be waiting for a handler that ignored cancellation.
    // Neither late input nor partial writes extend this final drain window.
    clearTimeout(this.partial);
    this.timer = setTimeout(
      () => this.close("slow"),
      this.server.settings.idleTimeoutMs,
    );
  }

  close(reason?: Failure) {
    if (this.state === "closed") return;
    this.state = "closed";
    clearTimeout(this.timer);
    clearTimeout(this.partial);
    clearTimeout(this.expiration);
    this.detach();
    if (reason && this.metrics) {
      if (reason === "slow") this.metrics.slowClosures++;
      else if (reason === "error") this.metrics.errors++;
      else this.metrics.rejected++;
    }
    const stalled = this.writer.pending;
    this.writer.close();
    this.authentication.abort();
    for (const controller of this.calls.values()) controller.abort();
    this.calls.clear();
    if (reason || stalled) this.socket.terminate();
    else this.socket.close();
  }
}
