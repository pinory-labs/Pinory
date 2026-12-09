import { randomUUID, createHash } from "node:crypto";
import { readdirSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { pathKey } from "./path-utils.ts";

export type ExtensionDiagnostic = { id: string; at: string; stage: "mcp" | "json" | "http" | "websocket" | "reload" | "service" | "service-reconcile"; status: "pending" | "succeeded" | "failed" | "cancelled"; durationMs?: number; revision: string; runtimeId: string };
const records: Array<ExtensionDiagnostic & { project: string; path: string }> = [];

/** An allowlist, rather than a logger: no payloads or arbitrary error text enter this store. */
export function beginExtensionDiagnostic(projectDir: string, packagePath: string, stage: ExtensionDiagnostic["stage"], revision: string, runtimeId: string) {
  const start = performance.now();
  const record = { id: randomUUID(), at: new Date().toISOString(), stage, status: "pending" as ExtensionDiagnostic["status"], revision, runtimeId, project: pathKey(projectDir), path: pathKey(packagePath) };
  records.push(record); if (records.length > 200) records.shift();
  return (status: ExtensionDiagnostic["status"]) => { if (record.status !== "pending") return; record.status = status; Object.assign(record, { durationMs: Math.round(performance.now() - start) }); };
}
export function extensionDiagnostics(projectDir: string, packagePath: string): ExtensionDiagnostic[] {
  return records.filter(item => item.project === pathKey(projectDir) && item.path === pathKey(packagePath)).slice(-60)
    .map(({ project: _, path: __, ...item }) => ({ ...item }));
}
/** Snapshot the installed package assets once per runtime, never per operation. */
export function extensionRevision(packagePath: string): string {
  const hash = createHash("sha256"); let count = 0;
  const walk = (directory: string, prefix: string) => {
    for (const name of readdirSync(directory).sort()) {
      if (["node_modules", ".git", ".pi"].includes(name)) continue;
      const file = join(directory, name), info = lstatSync(file), key = `${prefix}/${name}`;
      if (++count > 20_000) throw new Error("Extension package contains too many assets");
      if (info.isDirectory()) walk(file, key);
      else hash.update(`${key}:${info.size}:${info.mtimeMs}\n`);
    }
  };
  walk(packagePath, "");
  return hash.digest("hex").slice(0, 16);
}
