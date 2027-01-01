import { Service } from "stele-core";
import { snapshotEvent, type EventType } from "./contract";

type Handler<T> = (data: Readonly<T>) => void | Promise<void>;
type Registration = (data: unknown) => void | Promise<void>;

export class LocalEvents extends Service {
  private readonly subscribers = new Map<
    EventType<unknown>,
    Set<Registration>
  >();

  subscribe<T>(type: EventType<T>, handler: Handler<T>): () => void {
    let handlers = this.subscribers.get(type);
    if (!handlers) {
      handlers = new Set();
      this.subscribers.set(type, handlers);
    }
    // A registration has its own identity, even when it wraps the same handler.
    const registration = (data: unknown) => handler(data as Readonly<T>);
    handlers.add(registration);
    return () => {
      if (handlers.delete(registration) && !handlers.size)
        this.subscribers.delete(type);
    };
  }

  async publish<T>(type: EventType<T>, value: NoInfer<T>): Promise<void> {
    const handlers = Array.from(this.subscribers.get(type) ?? []);
    await this.deliver(type, snapshotEvent(type, value), handlers);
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
