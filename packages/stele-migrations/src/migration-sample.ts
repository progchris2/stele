import { isDeepStrictEqual } from "node:util";
import { previousFields } from "./migration-generate";
import {
  anonymize,
  normalize,
  representative,
  SampleError,
  type SampleTable,
  type ColumnType,
} from "./migration-sample-data";
import { readSource, type Reader } from "./migration-sample-source";
import type { Row, SimulationTarget } from "./migration-simulate";
import type { Script } from "./migration-simulate-sql";
import type { Project } from "./project";
import type { SimulationTrace } from "./migration-report-data";

export type SampleOptions = { limit: number; application: boolean };

function samplingPlan(target: SimulationTarget, steps: Script[]) {
  const tables = new Map<string, SampleTable>();
  const affected = new Set<string>();
  const references = new Map<string, string>();
  if ("items" in target) {
    const { items, engine } = target;
    const last = items.at(-1)!;
    const key = engine === "mongodb" ? "_id" : "id";
    const next = previousFields(last, engine);
    for (const [name, item] of new Map(
      items.slice(0, -1).map((item) => [item.table, item]),
    )) {
      const fields = new Map<string, ColumnType>([[key, "string"]]);
      const changed = new Set<string>();
      const required = new Set<string>();
      for (const field of previousFields(item, engine)) {
        fields.set(field.key, field.type);
        if (name !== last.table) continue;
        const proposed = next.find((f) => f.key === field.key);
        if (!isDeepStrictEqual(field, proposed)) changed.add(field.key);
        if (
          proposed &&
          ((field.nullable && !proposed.nullable) ||
            (field.optional && !proposed.optional))
        )
          required.add(field.key);
      }
      tables.set(name, { key, fields, changed, required });
    }
    if (tables.has(last.table)) affected.add(last.table);
  } else {
    const before = steps.at(-2)?.snapshot;
    const after = steps.at(-1)!.snapshot!;
    for (const { name, columns } of before?.tables ?? []) {
      const key = columns.find((field) => field.primary)?.name;
      if (!key) throw new SampleError("Sampling requires a primary key.");
      const fields = new Map<string, ColumnType>();
      const changed = new Set<string>();
      const required = new Set<string>(),
        unique = new Set<string>();
      const next = after.tables.find((table) => table.name === name)?.columns;
      if (!isDeepStrictEqual(columns, next)) affected.add(name);
      for (const column of columns) {
        const field = column.name;
        const path = name + "." + field;
        const parent = column.references;
        if (parent) references.set(path, parent.table + "." + parent.column);
        fields.set(
          field,
          column.type === "float"
            ? "number"
            : column.type === "text"
              ? "string"
              : (column.type as ColumnType),
        );
        const proposed = next?.find((c) => c.name === field);
        if (!isDeepStrictEqual(column, proposed)) changed.add(field);
        if (proposed && column.nullable && !proposed.nullable)
          required.add(field);
        if (proposed?.unique && !column.unique) unique.add(field);
      }
      tables.set(name, { key, fields, changed, required, unique });
    }
  }
  if (!affected.size)
    throw new SampleError(
      "Sampling requires a migration affecting an existing table or collection.",
    );
  return { tables, affected, references };
}

type Plan = ReturnType<typeof samplingPlan>;
async function collect(
  plan: Plan,
  read: Reader,
  limit: number,
  signal: AbortSignal,
  trace?: SimulationTrace,
) {
  const { tables, affected, references } = plan;
  const rows = new Map<string, Row[]>();
  const keys = new Map<string, Set<Row[string]>>();
  let selected = 0,
    related = 0;
  let queue = new Map<string, Row[]>();
  function append(name: string, list: Row[]) {
    const key = tables.get(name)!.key;
    const ids = keys.get(name) ?? new Set();
    for (const row of list) {
      const id = row[key]!;
      if (ids.has(id))
        throw new SampleError("Sampling requires unique primary keys.");
      ids.add(id);
    }
    keys.set(name, ids);
    if (!rows.has(name)) rows.set(name, []);
    rows.get(name)!.push(...list);
    queue.set(name, list);
  }
  try {
    for (const name of affected) {
      signal.throwIfAborted();
      const table = tables.get(name)!;
      const size = Math.min(10000, Math.max(128, limit * 4));
      const candidates = (await read(name, table, size)).map((row) =>
        normalize(table, row),
      );
      if (!candidates.length)
        throw new SampleError(
          "Sampling found no existing rows for the migration.",
        );
      const list = representative(table, candidates, limit);
      trace?.selected(name, candidates.length, list.length);
      append(name, list);
      selected += list.length;
    }
    // Expand in batches so repeated references only fetch a parent once. A
    // separate bound prevents an unbounded walk through a self-referencing table.
    for (let depth = 0; queue.size; depth++) {
      if (depth > 64)
        throw new SampleError("Sampling exceeded the reference depth limit.");
      const missing = new Map<string, Set<Row[string]>>();
      for (const [path, to] of references) {
        const [name, field] = path.split(".") as [string, string];
        const list = queue.get(name);
        if (!list) continue;
        const [parent, key] = to.split(".") as [string, string];
        if (
          !tables.get(name)!.fields.has(field) ||
          tables.get(parent)?.key !== key
        )
          throw new SampleError(
            "Sampling requires references to a managed primary key.",
          );
        for (const row of list) {
          const id = row[field];
          if (id == null || keys.get(parent)?.has(id)) continue;
          if (!missing.has(parent)) missing.set(parent, new Set());
          missing.get(parent)!.add(id);
        }
      }
      queue = new Map();
      for (const [parent, set] of missing) {
        const ids = [...set];
        related += ids.length;
        if (related > 10000)
          throw new SampleError(
            "Sampling exceeded the limit of 10000 related rows.",
          );
        const table = tables.get(parent)!;
        const list: Row[] = [];
        for (let i = 0; i < ids.length; i += 500) {
          signal.throwIfAborted();
          const batch = ids.slice(i, i + 500);
          const result = await read(parent, table, batch.length, batch);
          list.push(...result.map((row) => normalize(table, row)));
        }
        append(parent, list);
        if (ids.some((id) => !keys.get(parent)!.has(id)))
          throw new SampleError(
            "Sampling could not resolve a required reference.",
          );
      }
    }
    return { rows, selected, related };
  } finally {
    if (trace)
      for (const [name, list] of rows)
        trace.recordRows(name, list, "sample", keys);
  }
}

export async function prepareSample(
  project: Project,
  target: SimulationTarget,
  steps: Script[],
  options: SampleOptions,
  signal: AbortSignal,
  trace?: SimulationTrace,
) {
  try {
    const plan = samplingPlan(target, steps);
    return await readSource(
      project,
      target.engine,
      options.application,
      async (read, references) => {
        for (const [path, parent] of references) {
          if (plan.references.has(path) && plan.references.get(path) !== parent)
            throw new SampleError("Sampling found conflicting references.");
          plan.references.set(path, parent);
        }
        trace?.references(plan.references);
        const { rows, selected, related } = await collect(
          plan,
          read,
          options.limit,
          signal,
          trace,
        );
        return {
          rows: anonymize(
            plan.tables,
            plan.references,
            rows,
            project.settings.simulation.sampling?.rules,
            trace,
          ),
          selected,
          related,
        };
      },
    );
  } catch (error) {
    // Never propagate driver details, URLs, query parameters or raw data.
    if (error instanceof SampleError) throw error;
    throw new SampleError(
      "Sampling failed. Check source, schema and read permissions.",
    );
  }
}
