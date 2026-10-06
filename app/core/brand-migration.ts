import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function merge(previous: Record<string, unknown>, current: Record<string, unknown>): Record<string, unknown> {
  const result = { ...previous, ...current };
  for (const key of Object.keys(current)) {
    if (record(previous[key]) && record(current[key])) result[key] = merge(previous[key], current[key]);
  }
  return result;
}

/** Only migrate the host namespace. IDs, SecretRefs and Pi transcript records are opaque. */
export function migrateHostNamespace(config: Record<string, unknown>): boolean {
  if (!record(config.piagentui)) return false;
  config.pinory = { ...merge(config.piagentui, record(config.pinory) ? config.pinory : {}), hostConfigVersion: 1 };
  delete config.piagentui;
  return true;
}

export function writeJsonAtomic(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.partial`;
  try {
    writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
}

/** Plugin workers receive both spellings, with Pinory values taking precedence. */
export function hostEnvironmentAliases(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const result = { ...env };
  for (const name of Object.keys(env)) {
    if (!name.startsWith("PINORY_") && !name.startsWith("PIAGENTUI_")) continue;
    const suffix = name.replace(/^(PINORY|PIAGENTUI)_/, "");
    const value = env[`PINORY_${suffix}`] ?? env[`PIAGENTUI_${suffix}`];
    result[`PINORY_${suffix}`] = result[`PIAGENTUI_${suffix}`] = value;
  }
  return result;
}
