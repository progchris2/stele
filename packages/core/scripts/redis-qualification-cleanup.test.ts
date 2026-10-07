import { describe, expect, it } from "vitest";
import { CleanupDeadline, guardedCleanup, isMissingContainer, recoverCreatedContainer, validatedOwnedID } from "./redis-qualification-cleanup";

const owner = "life02-test-unique";
const image = `sha256:${"b".repeat(64)}`;
const id = "a".repeat(64);
const owned = () => ({ Id: id, Name: `/${owner}`, Image: image, Config: { Labels: { "stele.life02.owner": owner } } });

describe("real Redis qualification cleanup safety helpers", () => {
  it("recovers a late daemon create using only the exact generated name", async () => {
    const names: string[] = [];
    const result = await recoverCreatedContainer(owner, image, async name => {
      names.push(name);
      if (names.length === 1) throw new Error("docker inspect failed (1): Error: No such object");
      return owned();
    }, AbortSignal.timeout(1_000), 1);
    expect(result).toBe(id);
    expect(names).toEqual([owner, owner]);
  });

  it("refuses mismatched name, ownership label, image and ID", () => {
    const candidates = [
      { ...owned(), Name: "/someone-else" },
      { ...owned(), Image: "other-image" },
      { ...owned(), Id: "short" },
      { ...owned(), Config: { Labels: { "stele.life02.owner": "other-owner" } } },
    ];
    for (const candidate of candidates) expect(() => validatedOwnedID(candidate, owner, image)).toThrow("Refusing container recovery");
  });

  it("does not treat daemon permission/errors as container absence", async () => {
    expect(isMissingContainer(new Error("permission denied: no such object"))).toBe(false);
    await expect(recoverCreatedContainer(owner, image, async () => {
      throw new Error("docker inspect failed (1): permission denied");
    }, AbortSignal.timeout(1_000), 1)).rejects.toThrow("permission denied");
  });

  it("disconnect/server errors and hangs cannot bypass removal or evidence", async () => {
    const deadline = new CleanupDeadline(1_000);
    const called: string[] = [];
    try {
      const errors = await guardedCleanup(deadline, [
        { name: "disconnect", capMs: 100, run: () => { throw new Error("disconnect failed"); } },
        { name: "serverStop", capMs: 20, run: () => new Promise(() => {}) },
        { name: "remove", capMs: 100, run: () => { called.push("remove"); } },
        { name: "verifyRemoval", capMs: 100, run: () => { called.push("verifyRemoval"); } },
        { name: "evidence", capMs: 100, run: () => { called.push("evidence"); } },
      ]);
      expect(Object.keys(errors)).toEqual(["disconnect", "serverStop"]);
      expect(called).toEqual(["remove", "verifyRemoval", "evidence"]);
    } finally { deadline.close(); }
  });

  it("enforces the independent global deadline even for a non-settling operation", async () => {
    const deadline = new CleanupDeadline(30);
    const started = Date.now();
    let signal: AbortSignal | undefined;
    try {
      await expect(deadline.run("hang", 5_000, phaseSignal => {
        signal = phaseSignal;
        return new Promise(() => {});
      })).rejects.toThrow(/deadline/i);
      expect(signal?.aborted).toBe(true);
      expect(Date.now() - started).toBeLessThan(1_000);
      await expect(deadline.run("after expiry", 10, () => {})).rejects.toThrow(/deadline/i);
    } finally { deadline.close(); }
  });

  it("bounds ambiguous create recovery when the daemon never exposes a container", async () => {
    const deadline = new CleanupDeadline(1_000);
    let calls = 0;
    try {
      await expect(deadline.run("recover", 20, signal => recoverCreatedContainer(owner, image, async name => {
        expect(name).toBe(owner);
        calls++;
        throw new Error("docker inspect failed (1): error: no such object");
      }, signal, 1))).rejects.toThrow(/deadline/i);
      const callsAtDeadline = calls;
      await Bun.sleep(10);
      expect(calls).toBe(callsAtDeadline);
    } finally { deadline.close(); }
  });

  it("verification still runs after an ambiguous rm result", async () => {
    const deadline = new CleanupDeadline(1_000);
    let verified = false;
    try {
      const errors = await guardedCleanup(deadline, [
        { name: "remove", capMs: 100, run: () => { throw new Error("docker rm command deadline exceeded"); } },
        { name: "verifyRemoval", capMs: 100, run: () => { verified = true; } },
      ]);
      expect(errors.remove).toContain("deadline");
      expect(verified).toBe(true);
    } finally { deadline.close(); }
  });
});
