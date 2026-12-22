import { existsSync } from "node:fs";
import { join } from "node:path";

/** Discovery and packaging must agree on Pi's implicit package entry. */
export function extensionRuntimeEntries(root: string, value: unknown): string[] {
  const entries = Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && !!item.trim())
    : [];
  if (entries.length) return entries;
  const entry = ["./index.ts", "./index.js"].find(path => existsSync(join(root, path)));
  return entry ? [entry] : [];
}
