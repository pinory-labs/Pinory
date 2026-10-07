import { extensionDataPath, extensionDataSegments } from "../../../resources/plugin-runtime/extension-data.ts";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, openSync, closeSync, readFileSync, writeFileSync, unlinkSync, realpathSync } from "node:fs";
import { join, relative, isAbsolute, resolve } from "node:path";
import { writeJsonAtomic } from "../json-file.ts";
import { checkAppValue, maxAppStateBytes } from "./validation.ts";
export { checkAppValue, maxAppStateBytes } from "./validation.ts";
import { appSegment } from "./manifest.ts";
import type { AppDeclaration, AppSnapshot, AppPatch } from "../../shared/apps.ts";

export function appDataPath(ownerRoot: string, packageId: string, appId: string, instanceId = "default"): string {
  return join(extensionDataPath(ownerRoot, appSegment(packageId), "app"), appSegment(appId), appSegment(instanceId));
}

export class AppConflict extends Error {
  readonly snapshot: AppSnapshot;
  constructor(snapshot: AppSnapshot) { super("数据已在其他窗口或操作中更新，请重新读取后再保存。"); this.snapshot = snapshot; }
}
type Receipt = { id: string; hash: string; revision: number };
type StoredSnapshot = AppSnapshot & { receipts?: Receipt[] };

/** Resolve each component and reject links/junctions before opening user data. */
export function appDataDirectory(ownerRoot: string, packageId: string, appId: string, instanceId = "default"): string {
  const root = realpathSync(ownerRoot);
  let current = root;
  for (const segment of [".pi", "data", ...extensionDataSegments(appSegment(packageId), "app"), appSegment(appId), appSegment(instanceId)]) {
    current = join(current, segment);
    if (!existsSync(current)) {
      try { mkdirSync(current); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    }
    if (lstatSync(current).isSymbolicLink() || !lstatSync(current).isDirectory()) throw new Error("App data path must not contain links");
    const child = relative(root, realpathSync(current));
    if (child.startsWith("..") || isAbsolute(child)) throw new Error("App data path escaped owner root");
  }
  return current;
}

export function readAppState(directory: string, declaration: AppDeclaration): AppSnapshot {
  return publicSnapshot(readStored(directory, declaration));
}

function readStored(directory: string, declaration: AppDeclaration): StoredSnapshot {
  const path = join(directory, "state.json");
  if (!existsSync(path)) {
    checkAppValue(declaration.initialState, declaration.stateSchema);
    return { revision: 0, storageVersion: declaration.storageVersion, state: structuredClone(declaration.initialState), updatedAt: "" };
  }
  if (lstatSync(path).isSymbolicLink() || lstatSync(path).size > maxAppStateBytes + 64_000) throw new Error("Invalid App state file");
  const stored = JSON.parse(readFileSync(path, "utf8")) as StoredSnapshot;
  if (!Number.isSafeInteger(stored.revision) || stored.revision < 0 || stored.storageVersion !== declaration.storageVersion) {
    throw new Error("App 数据版本不兼容；原数据已保留，请安装兼容版本或执行经过验证的迁移。");
  }
  checkAppValue(stored.state, declaration.stateSchema);
  return stored;
}

function publicSnapshot(snapshot: StoredSnapshot): AppSnapshot {
  return { revision: snapshot.revision, storageVersion: snapshot.storageVersion, state: snapshot.state, updatedAt: snapshot.updatedAt };
}

export function applyAppPatch(state: unknown, patches: AppPatch[]): unknown {
  if (!Array.isArray(patches) || patches.length > 500) throw new Error("Invalid App patch list");
  const result = structuredClone(state);
  for (const patch of patches) {
    if (!patch || !["set", "remove"].includes(patch.op) || !Array.isArray(patch.path) || !patch.path.length || patch.path.length > 32) throw new Error("Invalid App patch");
    let parent = result as Record<string, unknown>;
    for (const key of patch.path) {
      if (typeof key !== "string" || ["__proto__", "prototype", "constructor"].includes(key)) throw new Error("Invalid App patch path");
    }
    for (const key of patch.path.slice(0, -1)) {
      if (!parent || typeof parent !== "object" || !Object.hasOwn(parent, key)) throw new Error("App patch path does not exist");
      if (Array.isArray(parent) && !/^(0|[1-9]\d*)$/.test(key)) throw new Error("Invalid App array index");
      parent = parent[key] as Record<string, unknown>;
    }
    if (!parent || typeof parent !== "object") throw new Error("App patch parent is not an object");
    const key = patch.path.at(-1)!;
    if (Array.isArray(parent) && (!/^(0|[1-9]\d*)$/.test(key) || !Number.isSafeInteger(Number(key)) || Number(key) > parent.length || (patch.op === "remove" && Number(key) >= parent.length))) throw new Error("Invalid App array index");
    if (patch.op === "remove") {
      if (!Object.hasOwn(parent, key)) throw new Error("App patch path does not exist");
      if (Array.isArray(parent)) parent.splice(Number(key), 1); else delete parent[key];
    } else parent[key] = patch.value;
  }
  return result;
}

export async function commitAppState(options: {
  directory: string; declaration: AppDeclaration; expectedRevision: number; requestId: string;
  state?: unknown; patches?: AppPatch[]; validate?: () => void;
}): Promise<AppSnapshot> {
  if (!Number.isSafeInteger(options.expectedRevision) || options.expectedRevision < 0 || typeof options.requestId !== "string"
    || !/^[a-zA-Z0-9._:-]{1,128}$/.test(options.requestId)) throw new Error("Invalid App revision or request ID");
  if (options.patches !== undefined && options.state !== undefined) throw new Error("App commit must provide state or patches, not both");
  const payload = JSON.parse(checkAppValue(options.patches !== undefined ? { patches: options.patches } : { state: options.state })) as { state?: unknown; patches?: AppPatch[] };
  const inputHash = createHash("sha256").update(checkAppValue({ revision: options.expectedRevision, ...payload })).digest("hex");
  const release = await lockDirectory(options.directory);
  try {
    options.validate?.();
    const old = readStored(options.directory, options.declaration);
    const duplicate = old.receipts?.find(receipt => receipt.id === options.requestId);
    if (duplicate) {
      if (duplicate.hash !== inputHash) throw new Error("App request ID was reused with different input");
      return publicSnapshot(old);
    }
    if (old.revision !== options.expectedRevision) throw new AppConflict(publicSnapshot(old));
    const state = payload.patches !== undefined ? applyAppPatch(old.state, payload.patches) : payload.state;
    checkAppValue(state, options.declaration.stateSchema);
    const next: StoredSnapshot = { revision: old.revision + 1, storageVersion: options.declaration.storageVersion,
      state, updatedAt: new Date().toISOString(), receipts: [...(old.receipts ?? []), { id: options.requestId, hash: inputHash, revision: old.revision + 1 }].slice(-64) };
    atomicAppJson(join(options.directory, "state.json"), next);
    return publicSnapshot(next);
  } finally { release(); }
}

export function atomicAppJson(path: string, value: unknown): void {
  writeJsonAtomic(path, value, { compact: true });
}

async function lockDirectory(directory: string): Promise<() => void> {
  const lock = join(resolve(directory), ".write-lock");
  for (let attempt = 0; attempt < 200; attempt++) {
    try {
      const fd = openSync(lock, "wx", 0o600);
      writeFileSync(fd, String(process.pid)); closeSync(fd);
      return () => { unlinkSync(lock); };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      try {
        if (lstatSync(lock).isSymbolicLink()) throw new Error("Invalid App lock");
        const pid = Number(readFileSync(lock, "utf8"));
        if (Number.isSafeInteger(pid) && pid > 0) {
          try { process.kill(pid, 0); } catch (probe) { if ((probe as NodeJS.ErrnoException).code === "ESRCH") unlinkSync(lock); }
        }
      } catch (probe) { if ((probe as NodeJS.ErrnoException).code !== "ENOENT") throw probe; }
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  }
  throw new Error("App 数据正在保存，请稍后重试");
}
