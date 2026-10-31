import { lstatSync, readFileSync, readlinkSync, unlinkSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { confirmNamespaceRemoved, isProcessAlive } from "./file-lock.mjs";

let inspectNamespace;
export function setProfileNamespaceInspector(inspector) { inspectNamespace = inspector; }

export async function prepareProfileOwnership(lockPath) {
  let owner;
  try { owner = JSON.parse(readFileSync(join(lockPath, "owner.json"), "utf8")); } catch { return; }
  if (owner.ownerHostname && owner.ownerHostname !== hostname() && await inspectNamespace?.(owner.ownerHostname) === "absent") confirmNamespaceRemoved(owner.ownerHostname);
}

/** Called only while holding Pinory's exclusive Profile lease. Never touch profile contents. */
export async function recoverProfileSingletons(profileDir, { inspect = inspectNamespace, currentHostname = hostname(), alive = isProcessAlive, fs = { lstatSync, readlinkSync, unlinkSync } } = {}) {
  const lockPath = join(profileDir, "SingletonLock");
  let link;
  try {
    if (!fs.lstatSync(lockPath).isSymbolicLink()) throw new Error("unrecognized Chromium Profile lock; refusing to unlock");
    link = fs.readlinkSync(lockPath);
  } catch (error) { if (error.code === "ENOENT") return false; throw error; }
  const match = /^(.+)-(\d+)$/.exec(link);
  if (!match) throw new Error("unrecognized Chromium Profile owner; refusing to unlock");
  const [, ownerHost, pid] = match;
  if (!Number.isSafeInteger(Number(pid)) || Number(pid) <= 0) throw new Error("invalid Chromium Profile owner PID");
  const absent = ownerHost === currentHostname ? !alive(Number(pid)) : await inspect?.(ownerHost) === "absent";
  if (!absent) throw new Error(`browser Profile is in use or its owner cannot be verified: ${ownerHost}-${pid}`);
  const removable = [];
  for (const name of ["SingletonSocket", "SingletonCookie", "SingletonLock"]) {
    const path = join(profileDir, name);
    try {
      if (!fs.lstatSync(path).isSymbolicLink()) throw new Error(`unexpected Chromium ${name}; refusing to remove it`);
      removable.push(path);
    } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  if (fs.readlinkSync(lockPath) !== link) throw new Error("Chromium Profile ownership changed during recovery");
  for (const path of removable) fs.unlinkSync(path);
  return true;
}
