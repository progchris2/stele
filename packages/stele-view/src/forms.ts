import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  HttpContext,
  HttpException,
  Middleware,
  Next,
  Service,
} from "stele-core";

const key = "stele-view.session";

/** Server-side data only. Never send this snapshot to a client. */
export interface SessionState {
  readonly csrf: string;
  readonly entries: readonly [string, unknown][];
}

export class Session {
  private readonly data: Map<string, unknown>;
  private readonly changes = new Set<string>();
  private token: string;
  private rotating = false;
  private cleared = false;

  constructor(state?: SessionState) {
    this.token = state?.csrf ?? randomBytes(32).toString("hex");
    this.data = new Map(state ? structuredClone(state.entries) : []);
  }

  /** Merge touched keys into the latest store value, keeping other requests' changes. */
  snapshot(previous?: SessionState): SessionState {
    const next = new Map(
      previous && !this.cleared ? previous.entries : this.data,
    );
    for (const name of this.changes) {
      if (this.data.has(name)) next.set(name, this.data.get(name));
      else next.delete(name);
    }
    return { csrf: this.token, entries: structuredClone([...next]) };
  }

  static current(context: HttpContext) {
    const value = context.state.get(key);
    return value instanceof Session ? value : undefined;
  }
  static from(context: HttpContext) {
    const value = Session.current(context);
    if (!value) throw new Error("Register WebForms on this route");
    return value;
  }
  get csrf() {
    return this.token;
  }
  get rotated() {
    return this.rotating;
  }
  get(name: string) {
    return this.data.get(name);
  }
  set(name: string, value: unknown) {
    this.data.set(name, value);
    this.changes.add(name);
  }
  pull(name: string) {
    const value = this.data.get(name);
    if (this.data.delete(name)) this.changes.add(name);
    return value;
  }
  /** Rotate the identifier and token at a privilege boundary. */
  regenerate(clear = false) {
    if (clear) {
      this.data.clear();
      this.cleared = true;
    }
    this.token = randomBytes(32).toString("hex");
    this.rotating = true;
  }
  committed() {
    this.changes.clear();
    this.cleared = false;
    this.rotating = false;
  }
  accepts(candidate: string) {
    return (
      /^[a-f0-9]{64}$/.test(candidate) &&
      timingSafeEqual(Buffer.from(candidate), Buffer.from(this.token))
    );
  }
}

export interface SessionOptions {
  readonly secure?: boolean;
  readonly ttlSeconds?: number;
  readonly capacity?: number;
}

/** Bounded, process-local store. Override for a shared deployment. */
export class Sessions extends Service {
  readonly secure: boolean;
  readonly ttlSeconds: number;
  private readonly capacity: number;
  private readonly entries = new Map<
    string,
    { value: SessionState; expires: number }
  >();
  constructor(options: SessionOptions = {}) {
    super();
    this.secure = options.secure ?? true;
    this.ttlSeconds = options.ttlSeconds ?? 1800;
    this.capacity = options.capacity ?? 10000;
    for (const n of [this.ttlSeconds, this.capacity])
      if (!Number.isSafeInteger(n) || n < 1)
        throw new TypeError("Invalid session limit");
  }
  override async stop() {
    this.entries.clear();
  }

  async read(id: string): Promise<Session | undefined> {
    const entry = this.entries.get(id);
    if (!entry || entry.expires <= Date.now()) {
      this.entries.delete(id);
      return;
    }
    return new Session(entry.value);
  }
  async save(id: string, session: Session) {
    const existing = this.entries.get(id);
    // A previous request may have signed out or rotated this identifier.
    // Never resurrect it or overwrite a newer cookie in a late response.
    if (id && (!existing || existing.expires <= Date.now()))
      throw new HttpException({ status: 409, code: "SESSION_EXPIRED" });
    const value = session.snapshot(existing?.value);
    if (existing) this.entries.delete(id);
    if (!existing || session.rotated) id = randomBytes(32).toString("hex");
    session.committed();
    while (this.entries.size >= this.capacity)
      this.entries.delete(this.entries.keys().next().value!);
    this.entries.set(id, {
      value,
      expires: Date.now() + this.ttlSeconds * 1000,
    });
    return id;
  }
}

export class WebForms extends Middleware {
  static readonly inject = [Sessions] as const;
  constructor(private readonly store: Sessions) {
    super();
  }

  async handle(context: HttpContext, next: Next) {
    const name = this.store.secure ? "__Host-stele" : "stele-session";
    const cookies =
      context.headers
        .get("cookie")
        ?.split(";")
        .map((c) => c.trim()) ?? [];
    const id =
      cookies.find((c) => c.startsWith(name + "="))?.slice(name.length + 1) ??
      "";
    const existing = await this.store.read(id);
    if (!["GET", "HEAD", "OPTIONS"].includes(context.method)) {
      if (!existing || context.headers.get("sec-fetch-site") === "cross-site")
        throw HttpException.forbidden();
      const token =
        context.headers.get("X-XSRF-TOKEN") ??
        context.headers.get("X-CSRF-TOKEN") ??
        (context.headers
          .get("content-type")
          ?.split(";")[0]
          ?.trim()
          .toLowerCase() === "application/x-www-form-urlencoded"
          ? (await Form.fields(context)).get("_token")
          : null) ??
        "";
      if (!existing.accepts(token)) throw HttpException.forbidden();
    }
    const session = existing ?? new Session();
    context.state.set(key, session);
    const response = await next.run();
    const headers = new Headers(response.headers);
    const saved = await this.store.save(existing ? id : "", session);
    const flags =
      "; Path=/; SameSite=Lax; Max-Age=" +
      this.store.ttlSeconds +
      (this.store.secure ? "; Secure" : "");
    headers.append("Set-Cookie", name + "=" + saved + "; HttpOnly" + flags);
    headers.append("Set-Cookie", "XSRF-TOKEN=" + session.csrf + flags);
    headers.set("Cache-Control", "private, no-store");
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }
}

/** Small URL-encoded forms. JSON requests use the native Stele Validator. */
export abstract class Form<T> {
  private static readonly cache = new WeakMap<
    HttpContext,
    Promise<URLSearchParams>
  >();
  static fields(context: HttpContext) {
    let fields = this.cache.get(context);
    if (!fields) {
      fields = this.read(context);
      this.cache.set(context, fields);
    }
    return fields;
  }

  private static async read(context: HttpContext) {
    if (
      context.headers
        .get("content-type")
        ?.split(";")[0]
        ?.trim()
        .toLowerCase() !== "application/x-www-form-urlencoded"
    )
      throw new HttpException({ status: 415, code: "FORM_CONTENT_TYPE" });
    const reader = context.request.body?.getReader();
    const decoder = new TextDecoder();
    let text = "",
      size = 0;
    if (reader) {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > 65536) {
            await reader.cancel();
            throw new HttpException({ status: 413, code: "FORM_TOO_LARGE" });
          }
          text += decoder.decode(value, { stream: true });
        }
      } finally {
        reader.releaseLock();
      }
    }
    return new URLSearchParams(text + decoder.decode());
  }

  protected abstract validate(
    fields: URLSearchParams,
  ): { data: T } | { errors: Record<string, string> };
  async submit(context: HttpContext) {
    const fields = new URLSearchParams(await Form.fields(context));
    fields.delete("_token");
    return this.validate(fields);
  }
}
