import type { Migration } from "./migration-catalog";

export type Operation = {
  action: "status" | "up" | "down";
  steps: number | undefined;
  dryRun: boolean;
  allowDataLoss: boolean;
};

export type Entry = {
  version: string;
  checksum: string;
  state: string;
  identity: string;
  applied_at: string;
};

export interface Store {
  history(): Promise<Entry[]>;
  identity(table: string): Promise<string | undefined>;
  nonempty(table: string): Promise<boolean>;
  validate?(item: Migration, direction: "up" | "down"): Promise<void>;
  apply(item: Migration, owner: string | undefined): Promise<string>;
  revert(item: Migration, row: Entry, allowDataLoss: boolean): Promise<void>;
}

export function destructiveRollback(item: Migration) {
  if (item.plan?.kind !== "alter") return true;
  return !!item.plan.down.sql?.some(
    (sql) => !/^ALTER TABLE \S+ RENAME COLUMN /i.test(sql),
  );
}

export function protectData(table: string) {
  return new Error(
    "Cannot drop nonempty " +
      table +
      ". Back up the data and pass --yes --allow-data-loss to proceed.",
  );
}

// Applied versions must still match the exact reviewed files and the objects
// created by the runner. Pre-existing objects are visible but never adopted.
export async function runResources(
  items: Migration[],
  store: Store | undefined,
  op: Operation,
  validate?: (item: Migration, direction: "up" | "down") => void,
) {
  const rows = (await store?.history()) ?? [];
  const applied = new Map<string, Entry>();
  let last = -1;
  for (const row of rows) {
    if (row.state !== "applied" || !row.applied_at || !row.identity)
      throw new Error(
        "Interrupted migration " +
          row.version +
          ". Reconcile the history before continuing.",
      );
    const index = items.findIndex((item) => item.label === row.version);
    if (index <= last)
      throw new Error("Missing or out-of-order migration " + row.version);
    const item = items[index]!;
    if (item.checksum !== row.checksum)
      throw new Error("Modified migration " + row.version);
    applied.set(row.version, row);
    last = index;
  }
  if (!items.length) return ["No migrations."];
  const pending: Migration[] = [];
  const external: string[] = [];
  const status: string[] = [];
  const owners = new Map<string, string>();
  const unmanaged = new Set<string>();
  for (const [index, item] of items.entries()) {
    const row = applied.get(item.label);
    const id = await store?.identity(item.table);
    if (row) {
      if (
        id !== row.identity ||
        (item.plan?.kind === "alter" && owners.get(item.table) !== id)
      )
        throw new Error("Missing or replaced migration target " + item.table);
      owners.set(item.table, row.identity);
      status.push("applied  " + item.label + "  " + row.applied_at);
    } else if (id !== undefined && item.plan?.kind !== "alter") {
      unmanaged.add(item.table);
      const line =
        "external  " + item.label + " (already exists, not owned by Stele)";
      external.push(line);
      status.push(line);
    } else {
      if (index < last)
        throw new Error(
          "Missing migration history before " + items[last]!.label,
        );
      pending.push(item);
      const blocked = item.plan?.review.length || unmanaged.has(item.table);
      status.push((blocked ? "review  " : "pending  ") + item.label);
    }
  }
  const { action, steps, dryRun, allowDataLoss } = op;
  if (action === "status") return status;
  const up = action === "up";
  const selected = up
    ? pending.slice(0, steps)
    : items
        .filter((item) => applied.has(item.label))
        .reverse()
        .slice(0, steps ?? 1);
  if (!selected.length)
    return [...external, up ? "Already up to date." : "No applied migrations."];
  const output = [...external];
  // Check every target before the first destructive action, even on engines
  // that cannot roll back DDL. Each store rechecks immediately before drop.
  for (const item of selected) {
    if (item.plan?.review.length)
      throw new Error("Manual migration review required for " + item.label);
    if (unmanaged.has(item.table))
      throw new Error("Cannot alter external object " + item.table);
    validate?.(item, action);
    await store?.validate?.(item, action);
    if (
      !up &&
      destructiveRollback(item) &&
      !allowDataLoss &&
      (await store?.nonempty(item.table))
    ) {
      if (!dryRun) throw protectData(item.table);
      output.push(
        "Blocked nonempty " + item.table + " (requires --allow-data-loss)",
      );
    }
  }
  for (const item of selected) {
    if (dryRun)
      output.push((up ? "Would apply " : "Would revert ") + item.label);
    else {
      if (!store) throw new Error("Missing database");
      if (up)
        owners.set(item.table, await store.apply(item, owners.get(item.table)));
      else await store.revert(item, applied.get(item.label)!, allowDataLoss);
      output.push((up ? "Applied " : "Reverted ") + item.label);
    }
  }
  return output;
}
