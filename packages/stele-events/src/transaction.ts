import { AsyncLocalStorage } from "node:async_hooks";
import { snapshotEvent, type EventType } from "./contract";

/** Run work once and resolve only after the outer transaction commits. */
export interface TransactionOwner<S> {
  transaction<R>(work: (tx: S) => Promise<R>): Promise<R>;
}

export interface PendingEvents {
  add<T>(type: EventType<T>, value: NoInfer<T>): void;
}

export class CommittedPublicationError<R> extends AggregateError {
  readonly committed = true;

  constructor(
    errors: unknown[],
    readonly result: R,
  ) {
    super(errors, "Transaction committed but event delivery failed");
    this.name = "CommittedPublicationError";
  }
}

const batchLimit = 64;
type Publication = { type: EventType<unknown>; snapshot: unknown };

export class EventTransactions {
  private readonly active = new AsyncLocalStorage<true>();

  requireOutsideWork(): void {
    if (this.active.getStore())
      throw new Error(
        "Use pending.add instead of publishing or starting a nested transaction",
      );
  }

  async run<S, R>(
    owner: TransactionOwner<S>,
    work: (tx: S, pending: PendingEvents) => Promise<R>,
    deliver: (type: EventType<unknown>, snapshot: unknown) => Promise<void>,
  ): Promise<R> {
    const batch: Publication[] = [];
    let started = false;
    const result = await owner.transaction(async (tx) => {
      if (started) throw new Error("Transaction work cannot be retried");
      started = true;
      let open = true;
      const pending: PendingEvents = {
        add(type, value) {
          if (!open) throw new Error("Pending events are closed");
          const snapshot = snapshotEvent(type, value);
          if (batch.length >= batchLimit)
            throw new RangeError(
              `At most ${batchLimit} events per transaction`,
            );
          batch.push({ type, snapshot });
        },
      };
      try {
        return await this.active.run(true, work, tx, pending);
      } finally {
        open = false;
      }
    });

    // Only the owner's resolution confirms commit. A joined operation can still roll back.
    const errors: unknown[] = [];
    for (const { type, snapshot } of batch) {
      try {
        await deliver(type, snapshot);
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw new CommittedPublicationError(errors, result);
    return result;
  }
}
