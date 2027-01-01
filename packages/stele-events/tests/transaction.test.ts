import { ConfigService } from "stele-core";
import { DatabaseService } from "stele-database";
import {
  CommittedPublicationError,
  event,
  LocalEvents,
  type PendingEvents,
  type TransactionOwner,
} from "stele-events";
import { afterEach, beforeEach, expect, it } from "vitest";

const message = event("message", (raw) => {
  if (typeof raw !== "string" || !raw) throw new TypeError("Invalid message");
  return raw;
});
const owner: TransactionOwner<void> = { transaction: (work) => work() };
let events: LocalEvents;
let calls: string[];

beforeEach(async () => {
  events = new LocalEvents();
  await events.start();
  calls = [];
  events.subscribe(message, (value) => {
    calls.push(value);
  });
});

afterEach(async () => {
  await events.stop();
});

async function database() {
  const db = new DatabaseService(
    new ConfigService({ DATABASE_URL: "sqlite://:memory:" }),
  );
  await db.start();
  await db.query("CREATE TABLE reservations (sku TEXT)");
  return db;
}

it("waits for the outer commit", async () => {
  const db = await database();
  const failure = new Error("outer rollback");
  try {
    await expect(
      events.transaction(db, async (tx, pending) => {
        await db.withTransaction(async (joined) => {
          expect(joined).toBe(tx);
          await joined.query("INSERT INTO reservations VALUES ('A')");
          pending.add(message, "A");
        });
        throw failure;
      }),
    ).rejects.toBe(failure);
    const { rows } = await db.query("SELECT * FROM reservations");
    expect(rows).toHaveLength(0);
    expect(calls).toEqual([]);

    await expect(
      db.transaction(() =>
        events.transaction(db, async (_, pending) => pending.add(message, "B")),
      ),
    ).rejects.toThrow(/nested/i);
    expect(calls).toEqual([]);
  } finally {
    await db.stop();
  }
});

it("discards the batch when commit fails after work returns", async () => {
  const commitFailure = new Error("commit failed");
  const failing: TransactionOwner<void> = {
    async transaction(work) {
      await work();
      throw commitFailure;
    },
  };
  let runs = 0;
  const error = await events
    .transaction(failing, async (_, pending) => {
      runs++;
      pending.add(message, "A");
    })
    .catch((cause: unknown) => cause);
  expect(error).toBe(commitFailure);
  expect(runs).toBe(1);
  expect(calls).toEqual([]);
});

it("reports failure after commit without retry", async () => {
  const db = await database();
  const receipt = { sku: "A" };
  const failed = new Error("unavailable");
  const visible: object[] = [];
  events.subscribe(message, async (value) => {
    if (value === "A") {
      const { rows } = await db.query("SELECT * FROM reservations");
      visible.push(...rows);
      throw failed;
    }
  });
  try {
    const error = await events
      .transaction(db, async (tx, pending) => {
        await tx.query("INSERT INTO reservations VALUES ('A')");
        pending.add(message, "A");
        pending.add(message, "B");
        return receipt;
      })
      .catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(CommittedPublicationError);
    if (!(error instanceof CommittedPublicationError)) throw error;
    expect(error.committed).toBe(true);
    expect(error.result).toBe(receipt);
    expect(error.errors).toHaveLength(1);
    expect(error.errors[0].errors).toEqual([failed]);
    expect(calls).toEqual(["A", "B"]);
    expect(visible).toEqual([receipt]);
    expect((await db.query("SELECT * FROM reservations")).rows).toEqual([
      receipt,
    ]);
  } finally {
    await db.stop();
  }
});

it("keeps the failures of each publication in batch order", async () => {
  events.subscribe(message, (value) => {
    throw new Error(value);
  });
  const error = await events
    .transaction(owner, async (_, pending) => {
      pending.add(message, "A");
      pending.add(message, "B");
    })
    .catch((cause: unknown) => cause);
  if (!(error instanceof CommittedPublicationError)) throw error;
  expect(error.errors.map((publication) => publication.errors)).toEqual([
    [new Error("A")],
    [new Error("B")],
  ]);
});

it("drains both the outstanding commit and its subscribers on stop", async () => {
  const worked = Promise.withResolvers<void>();
  const commit = Promise.withResolvers<void>();
  const delivering = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const delayed: TransactionOwner<void> = {
    async transaction(work) {
      const result = await work();
      worked.resolve();
      await commit.promise;
      return result;
    },
  };
  events.subscribe(message, async () => {
    delivering.resolve();
    await finish.promise;
  });
  const result = events.transaction(delayed, async (_, pending) => {
    pending.add(message, "A");
    return "receipt";
  });
  await worked.promise;
  let stopped = false;
  const stop = events.stop().then(() => {
    stopped = true;
  });
  try {
    await expect(events.transaction(owner, async () => {})).rejects.toThrow();
    expect(stopped).toBe(false);
    expect(calls).toEqual([]);
    commit.resolve();
    await Promise.race([delivering.promise, result]);
    expect(calls).toEqual(["A"]);
    expect(stopped).toBe(false);
  } finally {
    commit.resolve();
    finish.resolve();
    await stop;
  }
  expect(await result).toBe("receipt");
});

it("isolates pending batches", async () => {
  const added = Promise.withResolvers<void>();
  const cancel = Promise.withResolvers<void>();
  const rollback = events.transaction(owner, async (_, pending) => {
    pending.add(message, "cancelled");
    added.resolve();
    await cancel.promise;
    throw new Error("rollback");
  });
  await added.promise;
  try {
    await events.transaction(owner, async (_, pending) => {
      pending.add(message, "committed");
    });
  } finally {
    cancel.resolve();
    await expect(rollback).rejects.toThrow("rollback");
  }
  expect(calls).toEqual(["committed"]);
});

it("guards indirect publication and nested transactions only on the active bus", async () => {
  const other = new LocalEvents();
  await other.start();
  const indirect = async () => {
    await Promise.resolve();
    await events.publish(message, "leaked");
  };
  const outside = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const result = events.transaction(owner, async (_, pending) => {
    pending.add(message, "cancelled");
    outside.resolve();
    await resume.promise;
    await other.publish(message, "independent");
    await expect(
      events.transaction(owner, async (_, nested) =>
        nested.add(message, "nested"),
      ),
    ).rejects.toThrow(/nested/i);
    await indirect();
  });
  try {
    await outside.promise;
    await events.publish(message, "outside");
    resume.resolve();
    await expect(result).rejects.toThrow(/pending/i);
    expect(calls).toEqual(["outside"]);
  } finally {
    resume.resolve();
    await other.stop();
  }
});

it("closes pending handles before owner confirmation and on rollback", async () => {
  let retained!: PendingEvents;
  const checking: TransactionOwner<void> = {
    async transaction(work) {
      const result = await work();
      expect(() => retained.add(message, "late")).toThrow();
      return result;
    },
  };
  await events.transaction(checking, async (_, pending) => {
    retained = pending;
  });
  await expect(
    events.transaction(owner, async (_, pending) => {
      retained = pending;
      throw new Error("rollback");
    }),
  ).rejects.toThrow("rollback");
  expect(() => retained.add(message, "later")).toThrow();
  expect(calls).toEqual([]);
});

it("copies and parses once at add, selecting subscribers only after commit", async () => {
  let parses = 0;
  const changed = event("changed", (raw) => {
    parses++;
    return raw as { state: { count: number } };
  });
  const original = { state: { count: 1 } };
  const seen: number[] = [];
  const remove = events.subscribe(changed, () => {
    seen.push(-1);
  });
  const delayed: TransactionOwner<void> = {
    async transaction(work) {
      const result = await work();
      remove();
      events.subscribe(changed, (value) => {
        seen.push(value.state.count);
      });
      return result;
    },
  };
  await events.transaction(delayed, async (_, pending) => {
    pending.add(changed, original);
    expect(parses).toBe(1);
    original.state.count++;
  });
  expect(parses).toBe(1);
  expect(seen).toEqual([1]);
});

it("rejects invalid data and overflow before publishing any part of the batch", async () => {
  await expect(
    events.transaction(owner, async (_, pending) => {
      pending.add(message, "valid");
      pending.add(message, "");
    }),
  ).rejects.toThrow(TypeError);
  expect(calls).toEqual([]);
  await expect(
    events.transaction(owner, async (_, pending) => {
      for (let i = 0; i < 65; i++) pending.add(message, String(i));
    }),
  ).rejects.toThrow(/64/);
  expect(calls).toEqual([]);
  await events.transaction(owner, async (_, pending) => {
    for (let i = 0; i < 64; i++) pending.add(message, String(i));
  });
  expect(calls).toHaveLength(64);
});

it("rejects a 65th addition before copying or parsing invalid input", async () => {
  let parses = 0;
  const counted = event("counted", (raw) => {
    parses++;
    return message.parse(raw);
  });
  const numeric = event("numeric", Number);
  await events.transaction(owner, async (_, pending) => {
    for (let i = 0; i < 64; i++) pending.add(counted, String(i));
    expect(() => pending.add(counted, "")).toThrow(RangeError);
    expect(() => pending.add(numeric, Infinity)).toThrow(RangeError);
  });
  expect(parses).toBe(64);
});

it("rechecks capacity when a parser adds the last event", async () => {
  await events.transaction(owner, async (_, pending) => {
    const reentrant = event("reentrant", (raw) => {
      pending.add(message, "last");
      return message.parse(raw);
    });
    for (let i = 0; i < 63; i++) pending.add(message, String(i));
    expect(() => pending.add(reentrant, "overflow")).toThrow(RangeError);
  });
  expect(calls).toHaveLength(64);
  expect(calls.at(-1)).toBe("last");
});

it("never repeats the work if an owner attempts a retry", async () => {
  const retrying: TransactionOwner<void> = {
    async transaction(work) {
      await work();
      return work();
    },
  };
  let runs = 0;
  await expect(
    events.transaction(retrying, async (_, pending) => {
      runs++;
      pending.add(message, "A");
    }),
  ).rejects.toThrow();
  expect(runs).toBe(1);
  expect(calls).toEqual([]);
});

it("takes a new subscriber snapshot for each committed event", async () => {
  const seen: string[] = [];
  events.subscribe(message, () => {
    events.subscribe(message, (value) => {
      seen.push(value);
    });
  });
  await events.transaction(owner, async (_, pending) => {
    pending.add(message, "A");
    pending.add(message, "B");
  });
  expect(seen).toEqual(["B"]);
});
