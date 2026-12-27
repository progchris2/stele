import { isDeepStrictEqual } from "node:util";
import type { PersistenceDriver, SamplingRule } from "./config";
import type { Migration } from "./migration-catalog";
import { previousFields } from "./migration-generate";
import { emptyShape } from "./migration-review-sql";
import type { Row, SimulationTarget } from "./migration-simulate";
import type { Script } from "./migration-simulate-sql";

export type Status = "passed" | "failed";
type Timing = { name: string; status: Status; durationMs: number };
type Change = {
  kind:
    | "table"
    | "column"
    | "index"
    | "foreign key"
    | "collection"
    | "validator"
    | "default";
  name: string;
  action: "added" | "removed" | "changed";
  before: string | null;
  after: string | null;
};
type Field = {
  name: string;
  type: string;
  rules: Partial<Record<SamplingRule, number>>;
  masked: number;
  nulls: number;
  missing: number;
  duplicates: number;
};
type Table = {
  name: string;
  source: "sample" | "fixture" | "generated" | "unused";
  candidates: number;
  sampled: number;
  related: number;
  rows: number;
  inserted: number;
  fields: Field[];
};
type Relation = {
  from: string;
  to: string;
  links: number;
  parents: number;
  unresolved: number | null;
};
export type SimulationResult = {
  driver: PersistenceDriver;
  engine: SimulationTarget["engine"];
  version: string | null;
  status: Status;
  durationMs: number;
  rows: number;
  sampled: number;
  related: number;
  steps: Timing[];
  cleanup: Timing[];
  masking: { values: number; rules: Partial<Record<SamplingRule, number>> };
  changes: Change[];
  tables: Table[];
  relationships: Relation[];
  failure?: { stage: string; message: string };
};

export function elapsed(start: number) {
  return Math.round((performance.now() - start) * 100) / 100;
}

function validators(items: Migration[]) {
  const shape = emptyShape();
  for (const [table, item] of new Map(
    items.map((item) => [item.table, item]),
  )) {
    const columns = new Map([["_id", "string required"]]);
    for (const field of previousFields(item, "mongodb"))
      columns.set(
        field.key,
        field.type +
          (field.optional ? " optional" : " required") +
          (field.nullable ? " nullable" : ""),
      );
    shape.tables.set(table, columns);
  }
  return shape;
}

// Only structural metadata enters the report. Never serialize a driver error,
// a row, a SQL statement, a validator document or a default expression.
function diagnostic(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  for (const [pattern, description] of [
    [/cancelled|aborted/i, "Simulation cancelled."],
    [/not null|required column/i, "A required field has no value."],
    [/unique|duplicate/i, "A uniqueness constraint was violated."],
    [/reference|foreign key/i, "A reference could not be resolved."],
    [
      /validator|document/i,
      "Check the MongoDB validator and existing documents.",
    ],
    [/sampling.*no existing/i, "No source rows were available."],
    [
      /sampling.*existing table/i,
      "Sampling requires an existing table or collection.",
    ],
    [
      /sampling.*rule|sampling.*value/i,
      "Check field types and sampling rules.",
    ],
    [/sampling/i, "Check the sampling source, schema and read permissions."],
    [
      /schema mismatch/i,
      "The observed schema differs from the expected schema.",
    ],
    [/docker/i, "Check Docker or configure a dedicated simulation server."],
    [/unable to remove/i, "Temporary resource removal failed."],
    [
      /up\.sql|down\.sql|incomplete/i,
      "Complete both SQL directions and verify the proposed schema.",
    ],
  ] as const)
    if (pattern.test(message)) return description;
  return "Check the failed step and migration configuration.";
}

export class SimulationTrace {
  readonly result: SimulationResult;
  private readonly start = performance.now();
  private readonly tables = new Map<string, Table>();
  private readonly fields = new Map<string, Field>();
  private setupStart?: number;

  constructor(
    driver: PersistenceDriver,
    engine: SimulationTarget["engine"],
    version: string | null,
  ) {
    this.result = {
      driver,
      engine,
      version,
      status: "failed",
      durationMs: 0,
      rows: 0,
      sampled: 0,
      related: 0,
      steps: [],
      cleanup: [],
      masking: { values: 0, rules: {} },
      changes: [],
      tables: [],
      relationships: [],
    };
  }

  async measure<T>(
    name: string,
    work: () => T | Promise<T>,
    cleanup = false,
  ): Promise<T> {
    const timing: Timing = { name, status: "failed", durationMs: 0 };
    (cleanup ? this.result.cleanup : this.result.steps).push(timing);
    const start = performance.now();
    try {
      const value = await work();
      timing.status = "passed";
      return value;
    } catch (error) {
      this.result.failure ??= { stage: name, message: diagnostic(error) };
      throw error;
    } finally {
      timing.durationMs = elapsed(start);
    }
  }

  beginSetup() {
    this.setupStart = performance.now();
  }

  endSetup(status: Status) {
    if (this.setupStart === undefined) return;
    this.result.steps.push({
      name: "temporary database",
      status,
      durationMs: elapsed(this.setupStart),
    });
    delete this.setupStart;
  }

  finish(status: Status, error?: unknown) {
    const setupFailed = this.setupStart !== undefined;
    this.endSetup(status);
    this.result.durationMs = elapsed(this.start);
    this.result.status = status;
    if (status === "failed")
      this.result.failure ??= {
        stage: setupFailed ? "temporary database" : "simulation",
        message: diagnostic(error),
      };
  }

  schema(target: SimulationTarget, steps: Script[]) {
    const mongo = target.engine === "mongodb";
    const before =
      mongo && "items" in target
        ? validators(target.items.slice(0, -1))
        : (steps.at(-2)?.schema ?? emptyShape());
    const after =
      mongo && "items" in target
        ? validators(target.items)
        : steps.at(-1)!.schema;
    const change = (
      kind: Change["kind"],
      name: string,
      oldValue?: string,
      newValue?: string,
    ) => {
      if (oldValue === newValue) return;
      this.result.changes.push({
        kind,
        name,
        action:
          oldValue === undefined
            ? "added"
            : newValue === undefined
              ? "removed"
              : "changed",
        before: oldValue ?? null,
        after: newValue ?? null,
      });
    };
    for (const name of new Set([
      ...before.tables.keys(),
      ...after.tables.keys(),
    ])) {
      const old = before.tables.get(name),
        next = after.tables.get(name);
      change(
        mongo ? "collection" : "table",
        name,
        old && "present",
        next && "present",
      );
      for (const field of new Set([
        ...(old?.keys() ?? []),
        ...(next?.keys() ?? []),
      ]))
        change(
          mongo ? "validator" : "column",
          name + "." + field,
          old?.get(field),
          next?.get(field),
        );
      if (!old) continue;
      const table: Table = {
        name,
        source: "unused",
        candidates: 0,
        sampled: 0,
        related: 0,
        rows: 0,
        inserted: 0,
        fields: [],
      };
      for (const [key, type] of old) {
        const field: Field = {
          name: key,
          type,
          rules: {},
          masked: 0,
          nulls: 0,
          missing: 0,
          duplicates: 0,
        };
        table.fields.push(field);
        this.fields.set(name + "." + key, field);
      }
      this.tables.set(name, table);
      this.result.tables.push(table);
    }
    for (const name of new Set([
      ...before.indexes.keys(),
      ...after.indexes.keys(),
    ]))
      change("index", name, before.indexes.get(name), after.indexes.get(name));
    for (const name of new Set([
      ...before.references.keys(),
      ...after.references.keys(),
    ]))
      change(
        "foreign key",
        name,
        before.references.get(name),
        after.references.get(name),
      );
    for (const table of steps.at(-2)?.snapshot?.tables ?? []) {
      const next = steps
        .at(-1)
        ?.snapshot?.tables.find((t) => t.name === table.name);
      for (const column of table.columns) {
        const proposed = next?.columns.find((c) => c.name === column.name);
        if (
          column.default !== undefined &&
          proposed?.default !== undefined &&
          !isDeepStrictEqual(column.default, proposed.default)
        )
          change(
            "default",
            table.name + "." + column.name,
            "previous",
            "replaced",
          );
      }
    }
    this.references(before.references);
  }

  references(references: Map<string, string>) {
    for (const [from, to] of references) {
      if (
        !this.fields.has(from) ||
        !this.fields.has(to) ||
        this.result.relationships.some((r) => r.from === from)
      )
        continue;
      this.result.relationships.push({
        from,
        to,
        links: 0,
        parents: 0,
        unresolved: null,
      });
    }
  }

  selected(name: string, candidates: number, count: number) {
    const table = this.tables.get(name)!;
    table.candidates = candidates;
    table.sampled = count;
    this.result.sampled += count;
  }

  recordRows(
    name: string,
    rows: Row[],
    source: Table["source"],
    keys?: Map<string, Set<Row[string]>>,
  ) {
    const table = this.tables.get(name)!;
    table.source = source;
    table.rows = rows.length;
    if (source === "sample") {
      table.related = rows.length - table.sampled;
      this.result.related += table.related;
    }
    for (const field of table.fields) {
      const distinct = new Set<Row[string]>();
      for (const row of rows) {
        const value = row[field.name];
        if (!Object.hasOwn(row, field.name)) field.missing++;
        else if (value === null) field.nulls++;
        else if (distinct.has(value!)) field.duplicates++;
        else distinct.add(value!);
      }
      const relation = this.result.relationships.find(
        (r) => r.from === name + "." + field.name,
      );
      if (relation) {
        relation.links = rows.length - field.nulls - field.missing;
        relation.parents = distinct.size;
        if (keys) {
          const parent = keys.get(relation.to.split(".")[0]!);
          relation.unresolved = [...distinct].filter(
            (id) => !parent?.has(id),
          ).length;
        }
      }
    }
  }

  masked(path: string, rule: SamplingRule) {
    const field = this.fields.get(path)!;
    field.rules[rule] = (field.rules[rule] ?? 0) + 1;
    field.masked++;
    const { masking } = this.result;
    masking.values++;
    masking.rules[rule] = (masking.rules[rule] ?? 0) + 1;
  }

  inserted(name: string) {
    this.tables.get(name)!.inserted++;
    this.result.rows++;
  }
}
