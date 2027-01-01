import { Service } from "stele-core";
import { snapshotEvent, type EventType } from "./contract";

type Handler<T> = (data: Readonly<T>) => void | Promise<void>;
type Registration = (data: unknown) => void | Promise<void>;

export class LocalEvents extends Service {
  private accepting = false;
  private pending = 0;
  private drain: PromiseWithResolvers<void> | undefined;
  private readonly subscribers = new Map<
    EventType<unknown>,
    Set<Registration>
  >();

  override async start(): Promise<void> {
    if (this.drain) await this.drain.promise;
    this.accepting = true;
  }

  override stop(): Promise<void> {
    this.accepting = false;
    if (this.pending > 0) {
      this.drain ??= Promise.withResolvers<void>();
      return this.drain.promise;
    }
    this.subscribers.clear();
    return Promise.resolve();
  }

  private requireRunning(): void {
    if (!this.accepting) throw new Error("LocalEvents is not running");
  }

  subscribe<T>(type: EventType<T>, handler: Handler<T>): () => void {
    this.requireRunning();
    let handlers = this.subscribers.get(type);
    if (!handlers) {
      handlers = new Set();
      this.subscribers.set(type, handlers);
    }
    // A registration has its own identity, even when it wraps the same handler.
    const registration = (data: unknown) => handler(data as Readonly<T>);
    handlers.add(registration);
    return () => {
      const current = this.subscribers.get(type);
      if (current?.delete(registration) && !current.size)
        this.subscribers.delete(type);
    };
  }

  async publish<T>(type: EventType<T>, value: NoInfer<T>): Promise<void> {
    this.requireRunning();
    this.pending++;
    try {
      const handlers = Array.from(this.subscribers.get(type) ?? []);
      await this.deliver(type, snapshotEvent(type, value), handlers);
    } finally {
      this.pending--;
      if (this.pending === 0 && this.drain) {
        this.subscribers.clear();
        this.drain.resolve();
        this.drain = undefined;
      }
    }
  }

  private async deliver<T>(
    type: EventType<T>,
    snapshot: T,
    handlers: readonly Registration[],
  ): Promise<void> {
    const errors: unknown[] = [];
    for (const handler of handlers) {
      try {
        await handler(structuredClone(snapshot));
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length)
      throw new AggregateError(
        errors,
        `Handlers failed for event ${type.name}`,
      );
  }
}
