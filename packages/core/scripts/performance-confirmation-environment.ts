import { cpus, platform, arch, release, totalmem } from "node:os";
import { execFileSync } from "node:child_process";
import config from "./performance-confirmation-config-r3.json";

export type Environment = typeof config.environment.contract;
export function observeEnvironment(): Environment {
  const processors = cpus();
  return {
    bunVersion: process.versions.bun ?? "not-bun",
    platform: platform(), arch: arch(), osRelease: release(),
    cpuCount: processors.length, cpuModels: [...new Set(processors.map(cpu => cpu.model))].sort(),
    totalMemoryBytes: totalmem(),
    hardwareModel: platform() === "darwin" ? execFileSync("sysctl", ["-n", "hw.model"], { timeout: 1000, encoding: "utf8" }).trim() : "unsupported-host",
  };
}
export function compareEnvironment(actual: Environment, expected: Environment = config.environment.contract) {
  const fields = config.environment.allowedFields as (keyof Environment)[];
  const unexpectedFields = Object.keys(actual).filter(key => !fields.includes(key as keyof Environment));
  const mismatches = fields.filter(key => JSON.stringify(actual[key]) !== JSON.stringify(expected[key]));
  return { matches: mismatches.length === 0 && unexpectedFields.length === 0, mismatches, unexpectedFields, actual, expected };
}
export function requireEnvironment(actual = observeEnvironment(), expected = config.environment.contract) {
  const comparison = compareEnvironment(actual, expected);
  if (!comparison.matches) throw new Error(`Frozen environment mismatch: ${JSON.stringify(comparison)}`);
  return actual;
}
