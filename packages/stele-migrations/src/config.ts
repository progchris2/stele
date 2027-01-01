import { isScheduleCadence, type ScheduleCadence } from "stele-scheduler";
import { internalTable } from "./migration-internal";

export type PersistenceDriver = "database" | "orm" | "mongodb";

const rules = [
  "auto",
  "uuid",
  "email",
  "username",
  "phone",
  "redact",
  "shift-date",
] as const;
export type SamplingRule = (typeof rules)[number];
export interface MigrationSampling {
  sources?: Partial<
    Record<"sqlite" | "postgres" | "mysql" | "mongodb", string>
  >;
  rules?: Record<string, Record<string, SamplingRule>>;
  /** MongoDB references, e.g. { "books.owner": "users._id" }. */
  references?: Record<string, string>;
}

export const comparisonSeverity = {
  failure: "critical",
  cleanup: "critical",
  references: "critical",
  missingEngine: "critical",
  missingMigration: "warning",
  schema: "warning",
  duration: "warning",
  masking: "warning",
  volume: "warning",
  conditions: "warning",
} as const;
export type ComparisonRule = keyof typeof comparisonSeverity;
export type Severity = "info" | "warning" | "critical";
export interface ComparisonPolicy {
  durationIncreasePercent?: number;
  maskingCoverageDecreasePercent?: number;
  maxUnresolvedReferences?: number;
  volumeChangePercent?: number;
  severity?: Partial<Record<ComparisonRule, Severity>>;
}
export interface RetentionPolicy {
  keep?: number;
  olderThanDays?: number;
}
export interface BaselineRetention extends RetentionPolicy {
  trashRetentionDays?: number;
  engines?: Partial<
    Record<"sqlite" | "postgres" | "mysql" | "mongodb", RetentionPolicy>
  >;
}
export interface DistributedLock {
  /** Stable project and environment name shared by every writer. */
  namespace: string;
  backend?: "postgres" | "mysql" | "mongodb";
  scope?: "shared" | "per-server";
}

export type CleanupSchedule = ScheduleCadence & {
  persistence?: PersistenceDriver | "all";
  allDialects?: boolean;
  purgeExpired?: boolean;
  distributedLock?: DistributedLock;
};

export function validSchedulerId(value: unknown): value is string {
  return (
    typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/.test(value)
  );
}

function validLock(value: DistributedLock) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { namespace, backend, scope, ...extra } = value;
  return (
    !Object.keys(extra).length &&
    validSchedulerId(namespace) &&
    (backend === undefined ||
      ["postgres", "mysql", "mongodb"].includes(backend)) &&
    (scope === undefined || scope === "shared" || scope === "per-server")
  );
}

function validSchedule(value: CleanupSchedule) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const {
    dailyAtUtc: _dailyAtUtc,
    everyMinutes: _everyMinutes,
    persistence,
    allDialects,
    purgeExpired,
    distributedLock,
    ...extra
  } = value;
  if (
    Object.keys(extra).length ||
    (persistence !== undefined &&
      !["database", "orm", "mongodb", "all"].includes(persistence)) ||
    (allDialects !== undefined && typeof allDialects !== "boolean") ||
    (purgeExpired !== undefined && typeof purgeExpired !== "boolean") ||
    (distributedLock !== undefined && !validLock(distributedLock)) ||
    (allDialects && persistence === "mongodb")
  )
    return false;
  return isScheduleCadence(value);
}

export interface MigrationComparison extends ComparisonPolicy {
  baseline?: string;
  retention?: BaselineRetention;
  restorationRetention?: BaselineRetention;
  auditRetention?: BaselineRetention;
  cleanupSchedule?: CleanupSchedule;
  autoCleanup?: {
    afterReport: boolean;
    purgeExpired?: boolean;
  };
  engines?: Partial<
    Record<"sqlite" | "postgres" | "mysql" | "mongodb", ComparisonPolicy>
  >;
}

function validComparison(config: MigrationComparison) {
  const record = (value: unknown) =>
    value !== null && typeof value === "object" && !Array.isArray(value);
  if (!record(config)) return false;
  const {
    baseline,
    engines,
    retention,
    restorationRetention,
    auditRetention,
    cleanupSchedule,
    autoCleanup,
    ...global
  } = config;
  if (cleanupSchedule !== undefined && !validSchedule(cleanupSchedule))
    throw new Error(
      "Invalid simulation.comparison.cleanupSchedule in stele.config.ts",
    );
  if (
    autoCleanup !== undefined &&
    (!record(autoCleanup) ||
      !Object.hasOwn(autoCleanup, "afterReport") ||
      typeof autoCleanup.afterReport !== "boolean" ||
      (autoCleanup.purgeExpired !== undefined &&
        typeof autoCleanup.purgeExpired !== "boolean") ||
      Object.keys(autoCleanup).some(
        (key) => key !== "afterReport" && key !== "purgeExpired",
      ))
  )
    return false;
  function validRetention(value: RetentionPolicy, root: boolean): boolean {
    if (!record(value)) return false;
    return Object.entries(value).every(([key, v]) => {
      if (root && key === "engines")
        return (
          record(v) &&
          Object.entries(v).every(
            ([engine, policy]) =>
              ["sqlite", "postgres", "mysql", "mongodb"].includes(engine) &&
              validRetention(policy as RetentionPolicy, false),
          )
        );
      return (
        (key === "keep" ||
          key === "olderThanDays" ||
          (root && key === "trashRetentionDays")) &&
        Number.isSafeInteger(v) &&
        v > 0
      );
    });
  }
  for (const policy of [retention, restorationRetention, auditRetention])
    if (policy !== undefined && !validRetention(policy, true)) return false;
  if (
    baseline !== undefined &&
    (typeof baseline !== "string" || !baseline.endsWith(".json"))
  )
    return false;
  function validPolicy(policy: ComparisonPolicy) {
    if (!record(policy)) return false;
    return Object.entries(policy).every(([key, value]) => {
      if (key === "severity")
        return (
          record(value) &&
          Object.entries(value).every(
            ([rule, level]) =>
              Object.hasOwn(comparisonSeverity, rule) &&
              (level === "info" || level === "warning" || level === "critical"),
          )
        );
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
        return false;
      if (key === "maskingCoverageDecreasePercent") return value <= 100;
      if (key === "maxUnresolvedReferences") return Number.isSafeInteger(value);
      return key === "durationIncreasePercent" || key === "volumeChangePercent";
    });
  }
  return (
    validPolicy(global) &&
    (engines === undefined ||
      (record(engines) &&
        Object.entries(engines).every(
          ([engine, policy]) =>
            ["sqlite", "postgres", "mysql", "mongodb"].includes(engine) &&
            validPolicy(policy),
        )))
  );
}

export interface MigrationSimulation {
  required?: boolean;
  fixtures?: string;
  servers?: Partial<Record<"postgres" | "mysql" | "mongodb", string>>;
  sampling?: MigrationSampling;
  comparison?: MigrationComparison;
}

function validSampling(config: MigrationSampling) {
  const record = (value: unknown) =>
    !!value && typeof value === "object" && !Array.isArray(value);
  const field = /^[a-zA-Z_]\w{0,62}$/;
  const path = /^[a-zA-Z_]\w{0,62}\.[a-zA-Z_]\w{0,62}$/;
  if (
    !record(config) ||
    Object.entries(config).some(
      ([key, value]) =>
        !["sources", "rules", "references"].includes(key) || !record(value),
    )
  )
    return false;
  for (const [table, fields] of Object.entries(config.rules ?? {})) {
    if (
      !field.test(table) ||
      !record(fields) ||
      Object.entries(fields).some(
        ([key, rule]) => !field.test(key) || !rules.includes(rule),
      )
    )
      return false;
  }
  for (const [from, to] of Object.entries(config.references ?? {}))
    if (
      !path.test(from) ||
      typeof to !== "string" ||
      !path.test(to) ||
      !to.endsWith("._id")
    )
      return false;
  for (const [engine, url] of Object.entries(config.sources ?? {}))
    if (typeof url !== "string" || !validSampleUrl(engine, url)) return false;
  return true;
}

export function validSampleUrl(engine: string, url: string) {
  if (engine === "sqlite")
    return /^sqlite:\/\/(?!:memory:)[^?#]+(?:\?mode=(?:ro|rw|rwc))?$/.test(url);
  if (!URL.canParse(url)) return false;
  const parsed = new URL(url);
  return (
    !!parsed.hostname &&
    /^\/[^/]+$/.test(parsed.pathname) &&
    (engine === "postgres"
      ? /^postgres(?:ql)?:$/.test(parsed.protocol)
      : engine === "mysql"
        ? parsed.protocol === "mysql:"
        : engine === "mongodb" && /^mongodb(?:\+srv)?:$/.test(parsed.protocol))
  );
}

export interface PersistenceMapping {
  source: string;
  entity: string;
  table: string;
  drivers: readonly ("database" | "mongodb")[];
  columns?: Readonly<Record<string, string>>;
}

// Structural typing keeps the ORM optional for projects using other drivers.
export interface SteleOrmConfig {
  readonly entities: readonly {
    new (...args: never[]): object;
    readonly table: string;
    readonly columns: object;
    metadata(): unknown;
  }[];
  readonly dialect: "sqlite" | "postgres" | "mysql";
  readonly directory: string;
}

export interface SteleConfig {
  orm?: SteleOrmConfig;
  architecture?: "base" | "module" | "hexagonal";
  persistence?: "memory" | PersistenceDriver;
  drivers?: readonly PersistenceDriver[];
  templates?: string;
  mappings?: readonly PersistenceMapping[];
  simulation?: MigrationSimulation;
}

export function defineConfig<T extends SteleConfig>(
  config: T & Record<Exclude<keyof T, keyof SteleConfig>, never>,
): T {
  if (!config || typeof config !== "object" || Array.isArray(config))
    throw new Error("stele.config.ts must export a configuration object");
  for (const key of Object.keys(config))
    if (
      ![
        "orm",
        "architecture",
        "persistence",
        "drivers",
        "templates",
        "mappings",
        "simulation",
      ].includes(key)
    )
      throw new Error("Unknown stele.config.ts option " + key);
  if (
    config.architecture !== undefined &&
    !["base", "module", "hexagonal"].includes(config.architecture)
  )
    throw new Error("Invalid architecture in stele.config.ts");
  if (
    config.persistence !== undefined &&
    !["memory", "database", "orm", "mongodb"].includes(config.persistence)
  )
    throw new Error("Invalid persistence in stele.config.ts");
  if (
    config.drivers !== undefined &&
    (!Array.isArray(config.drivers) ||
      config.drivers.some(
        (key) => !["database", "orm", "mongodb"].includes(key),
      ) ||
      new Set(config.drivers).size !== config.drivers.length ||
      (config.persistence &&
        config.persistence !== "memory" &&
        !config.drivers.includes(config.persistence)))
  )
    throw new Error("Invalid drivers in stele.config.ts");
  if (
    config.templates !== undefined &&
    (typeof config.templates !== "string" || !config.templates.trim())
  )
    throw new Error("Invalid templates directory in stele.config.ts");
  const orm = config.orm;
  if (
    orm !== undefined &&
    (!orm ||
      typeof orm !== "object" ||
      Array.isArray(orm) ||
      Object.keys(orm).some(
        (key) => !["entities", "dialect", "directory"].includes(key),
      ) ||
      !["sqlite", "postgres", "mysql"].includes(orm.dialect) ||
      typeof orm.directory !== "string" ||
      !orm.directory.trim() ||
      !Array.isArray(orm.entities) ||
      orm.entities.some(
        (entity) =>
          typeof entity !== "function" ||
          typeof entity.metadata !== "function" ||
          typeof entity.table !== "string" ||
          !entity.columns,
      ))
  )
    throw new Error("Invalid orm configuration in stele.config.ts");
  if (config.mappings !== undefined) {
    if (!Array.isArray(config.mappings))
      throw new Error("Expected mappings in stele.config.ts to be an array");
    const targets = new Set<string>();
    for (const mapping of config.mappings as readonly PersistenceMapping[]) {
      if (
        !mapping ||
        typeof mapping !== "object" ||
        Object.keys(mapping).some(
          (k) =>
            !["source", "entity", "table", "drivers", "columns"].includes(k),
        ) ||
        typeof mapping.source !== "string" ||
        !mapping.source.endsWith(".ts") ||
        typeof mapping.entity !== "string" ||
        !/^[A-Za-z_]\w*$/.test(mapping.entity) ||
        typeof mapping.table !== "string" ||
        !/^[a-z][a-z0-9_]{0,62}$/.test(mapping.table) ||
        internalTable(mapping.table) ||
        !Array.isArray(mapping.drivers) ||
        !mapping.drivers.length ||
        (mapping.columns !== undefined &&
          (!mapping.columns ||
            typeof mapping.columns !== "object" ||
            Array.isArray(mapping.columns) ||
            Object.values(mapping.columns).some(
              (v) => typeof v !== "string" || !/^[A-Za-z]\w{0,62}$/.test(v),
            )))
      )
        throw new Error("Invalid persistence mapping in stele.config.ts");
      for (const driver of mapping.drivers) {
        const key = driver + "." + mapping.table;
        if (!["database", "mongodb"].includes(driver) || targets.has(key))
          throw new Error("Invalid or duplicate persistence mapping " + key);
        targets.add(key);
      }
    }
  }
  const sim = config.simulation;
  if (sim !== undefined) {
    if (
      !sim ||
      typeof sim !== "object" ||
      Array.isArray(sim) ||
      Object.keys(sim).some(
        (key) =>
          ![
            "required",
            "fixtures",
            "servers",
            "sampling",
            "comparison",
          ].includes(key),
      ) ||
      (sim.required !== undefined && typeof sim.required !== "boolean") ||
      (sim.fixtures !== undefined &&
        (typeof sim.fixtures !== "string" ||
          !sim.fixtures.endsWith(".json"))) ||
      (sim.servers !== undefined &&
        (!sim.servers ||
          typeof sim.servers !== "object" ||
          Array.isArray(sim.servers)))
    )
      throw new Error("Invalid simulation settings in stele.config.ts");
    if (sim.sampling !== undefined && !validSampling(sim.sampling))
      throw new Error("Invalid sampling settings in stele.config.ts");
    if (sim.comparison !== undefined && !validComparison(sim.comparison))
      throw new Error("Invalid comparison settings in stele.config.ts");
    for (const [engine, url] of Object.entries(sim.servers ?? {})) {
      const scheme =
        engine === "postgres"
          ? /^postgres(?:ql)?:\/\//
          : engine === "mysql"
            ? /^mysql:\/\//
            : engine === "mongodb"
              ? /^mongodb(?:\+srv)?:\/\//
              : undefined;
      if (
        !scheme ||
        typeof url !== "string" ||
        !scheme.test(url) ||
        !URL.canParse(url) ||
        !new URL(url).hostname
      )
        throw new Error("Invalid simulation server for " + engine);
    }
  }
  return config;
}
