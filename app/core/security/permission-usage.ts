import { createHash } from "node:crypto";
import { join } from "node:path";
import { statSync } from "node:fs";
import { hostStateDir } from "../paths.ts";
import { readJsonFile, writeJsonAtomic } from "../json-file.ts";
import { permissionCategory, permissionOwnerFromChain, permissionSourceKey } from "../../shared/permission-categories.ts";
import type { SecurityAuditEvent } from "./types.ts";
import { permissionSetting } from "../../shared/permission-settings.ts";

type Usage = Record<string, string[]>;
const cache = new Map<string, { signature: string; value: Usage }>();
function fileFor(projectDir: string) {
  return join(hostStateDir, "security/projects", createHash("sha256").update(projectDir).digest("hex").slice(0,24) + ".usage.json");
}
function signature(file: string) {
  try { const stat=statSync(file);return `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`; }
  catch(error) { if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error;return "missing"; }
}
export function readPermissionUsage(projectDir: string): Usage {
  const file=fileFor(projectDir),stamp=signature(file),old=cache.get(file);
  if(old?.signature===stamp)return old.value;
  const raw=readJsonFile(file),value:Usage={};
  if(raw&&typeof raw==='object'&&!Array.isArray(raw))for(const [key,categories] of Object.entries(raw).slice(0,1024)){
    if(!/^(?:runtime|app|plugin):[\w.-]{1,180}$/.test(key)||!Array.isArray(categories))continue;
    value[key]=[...new Set(categories.filter((c):c is string=>typeof c==='string'&&Boolean(permissionSetting(c))))];
  }
  cache.set(file,{signature:stamp,value});
  while(cache.size>64)cache.delete(cache.keys().next().value!);
  return value;
}
/** A bounded discovery index, never authority. Existing categories cost no extra writes. */
export function recordPermissionUsage(projectDir: string, event: SecurityAuditEvent) {
  if(event.type!=="requested")return;
  const category=permissionCategory(event.capability),owner=permissionOwnerFromChain(event.principal.chain);
  if(!category||!permissionSetting(category)||!["runtime","app","plugin"].includes(owner.kind))return;
  const file=fileFor(projectDir),key=permissionSourceKey(owner),cached=cache.get(file)?.value;
  if(cached?.[key]?.includes(category))return;
  const current=readPermissionUsage(projectDir);
  if(current[key]?.includes(category)||!current[key]&&Object.keys(current).length>=1024)return;
  const value=structuredClone(current);(value[key]??=[]).push(category);
  writeJsonAtomic(file,value);cache.set(file,{signature:signature(file),value});
}
