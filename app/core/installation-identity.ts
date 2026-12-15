import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { resourceOriginKey, type ResourceOrigin } from "./resource-origin.ts";

type Kind = "app" | "plugin";
export type ManagedResourceOrigin = ResourceOrigin & { version: string; sha256: string };
export const originFile = ".pinory-origin.json";

export function readResourceOrigin(path: string): ManagedResourceOrigin | undefined {
  try {
    const file = join(path, originFile);
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.size > 16384) return;
    const origin = JSON.parse(readFileSync(file, "utf8"));
    if (origin && ["marketId", "marketUrl", "packageId", "publisherId", "version", "sha256"]
      .every(key => typeof origin[key] === "string" && origin[key])) return origin;
  } catch { /* An absent or damaged source record does not establish origin. */ }
}

// Stable, portable keys for existing data, settings, worker and view APIs. Never edit the signed manifest.
const reserved = /^pny-market-[a-f0-9]{32}$/i;
function scopedId(kind: Kind, declared: string, origin: ResourceOrigin) {
  const key = JSON.stringify([kind, declared, resourceOriginKey(origin)]);
  return `pny-market-${createHash("sha256").update(key).digest("hex").slice(0, 32)}`;
}

export function importIdentity(kind: Kind, declared: string, origin?: ResourceOrigin) {
  if (reserved.test(declared)) throw new Error("Reserved installation identifier");
  return origin ? scopedId(kind, declared, origin) : declared;
}

export function installedIdentity(path: string, kind: Kind, declared: string): string {
  const folder = basename(path);
  if (reserved.test(declared)) throw new Error("Reserved installation identifier");
  if (!reserved.test(folder)) return declared;
  const origin = readResourceOrigin(path);
  if (!origin || folder !== scopedId(kind, declared, origin)) throw new Error("Installation identity does not match its origin");
  return folder;
}

export function declaredIdentity(path: string, kind: Kind, runtimeId: string) {
  if (!reserved.test(runtimeId)) return runtimeId;
  const file = join(path, `${kind}.json`);
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > 2 * 1024 * 1024) throw new Error("Invalid extension manifest");
  const declared = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, "")).id;
  if (typeof declared !== "string" || installedIdentity(path, kind, declared) !== runtimeId) throw new Error("Invalid extension identity");
  return declared;
}

export function invalidInstallationId(path: string, fallback: string) {
  const folder = basename(path);
  return reserved.test(folder) || reserved.test(fallback) ? folder : fallback;
}
