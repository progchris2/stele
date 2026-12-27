import { afterEach, expect, it, vi } from "vitest";
import { mongoScheduleSession } from "../src/mongo";

type Mongo = Parameters<typeof mongoScheduleSession>[0];
const namespaceKey = "a".repeat(64);
const checkpointKey = "b".repeat(64);
const checkpoint = {
  scheduledAt: 100,
  completedAt: 101,
  status: "unchanged",
  trash: 0,
  purge: 0,
} as const;

function database() {
  const lease = {
    schema: "stele-cleanup-v1",
    expiresAt: new Date(0),
    checkpoints: {},
  };
  const findOne = vi.fn().mockResolvedValue(lease);
  const command = vi.fn<Mongo["command"]>();
  const db = { command, collection: () => ({ findOne }) };
  return { db, lease, findOne, command };
}

afterEach(() => {
  vi.useRealTimers();
});

it("reads primary, majority-committed checkpoints and never writes when inspecting", async () => {
  const { db, command, findOne, lease } = database();
  findOne.mockResolvedValue({
    ...lease,
    checkpoints: { [checkpointKey]: checkpoint },
  });
  command.mockResolvedValue({ localTime: new Date(1000) });
  await mongoScheduleSession(db, namespaceKey, true, async (store) => {
    expect(await store.now()).toBe(1000);
    expect(await store.read(checkpointKey)).toEqual(checkpoint);
    await expect(store.save(checkpointKey, checkpoint)).rejects.toThrow();
    await expect(store.assertHeld()).rejects.toThrow();
  });
  expect(command).toHaveBeenCalledExactlyOnceWith(
    { hello: 1 },
    { readPreference: "primary" },
  );
  expect(findOne).toHaveBeenCalledWith(
    { _id: namespaceKey },
    {
      readPreference: "primary",
      readConcern: { level: "majority" },
    },
  );
});

it("renews the lease during a long review, then saves and releases only as its owner", async () => {
  vi.useFakeTimers();
  const { db, command, lease } = database();
  let owner = "";
  command.mockImplementation(async ({ update }) => {
    if (!owner)
      owner = (update as { $set: { owner: string } }[])[0]!.$set.owner;
    return { value: { ...lease, owner } };
  });
  await mongoScheduleSession(db, namespaceKey, false, async (store) => {
    expect(command).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(35_000);
    expect(command).toHaveBeenCalledTimes(4);
    await store.assertHeld();
    await store.save(checkpointKey, checkpoint);
  });
  expect(owner).toBeTruthy();
  const commands = command.mock.calls.map(([item]) => item);
  expect(commands).toHaveLength(7);
  for (const item of commands.slice(1, 6)) {
    expect(item.query).toMatchObject({
      _id: namespaceKey,
      owner,
      $expr: { $gt: ["$expiresAt", "$$NOW"] },
    });
    expect(item.writeConcern).toMatchObject({ w: "majority" });
    expect(item.update).toMatchObject([
      { $set: { owner, expiresAt: { $add: ["$$NOW", 30_000] } } },
    ]);
  }
  expect(commands[5]!.update).toMatchObject([
    { $set: { ["checkpoints." + checkpointKey]: { $literal: checkpoint } } },
  ]);
  expect(commands[6]!.query).toMatchObject({ _id: namespaceKey, owner });
  expect(vi.getTimerCount()).toBe(0);
});

it("keeps the timer idle during a slow explicit ownership check", async () => {
  vi.useFakeTimers();
  const { db, command, lease } = database();
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  command
    .mockResolvedValueOnce({ value: lease })
    .mockImplementationOnce(async ({ query }) => {
      await wait;
      return { value: { ...lease, owner: (query as { owner: string }).owner } };
    })
    .mockResolvedValue({ value: lease });
  await mongoScheduleSession(db, namespaceKey, false, async (store) => {
    const guard = store.assertHeld();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(command).toHaveBeenCalledTimes(2);
    release();
    await guard;
  });
  expect(command).toHaveBeenCalledTimes(3);
  expect(vi.getTimerCount()).toBe(0);
});

it("fails closed once a heartbeat fails even when the database recovers", async () => {
  vi.useFakeTimers();
  const { db, command, lease } = database();
  command
    .mockResolvedValueOnce({ value: lease })
    .mockRejectedValueOnce(new Error("network"))
    .mockResolvedValue({ value: lease });
  await expect(
    mongoScheduleSession(db, namespaceKey, false, async (store) => {
      await vi.advanceTimersByTimeAsync(30_000);
      await expect(store.assertHeld()).rejects.toThrow("lease");
      await expect(store.save(checkpointKey, checkpoint)).rejects.toThrow(
        "lease",
      );
    }),
  ).rejects.toThrow("lease");
  expect(command).toHaveBeenCalledTimes(3);
  expect(vi.getTimerCount()).toBe(0);
});

it("rejects foreign documents and corrupted checkpoints before cleanup", async () => {
  const { db, command, findOne, lease } = database();
  findOne.mockResolvedValueOnce({ ...lease, schema: "other" });
  const run = vi.fn();
  await expect(
    mongoScheduleSession(db, namespaceKey, false, run),
  ).rejects.toThrow("lease");
  expect(run).not.toHaveBeenCalled();
  findOne.mockResolvedValueOnce({
    ...lease,
    checkpoints: { [checkpointKey]: { ...checkpoint, extra: "private" } },
  });
  await expect(
    mongoScheduleSession(db, namespaceKey, true, (store) =>
      store.read(checkpointKey),
    ),
  ).rejects.toThrow("checkpoint");
  expect(command).not.toHaveBeenCalled();
});
