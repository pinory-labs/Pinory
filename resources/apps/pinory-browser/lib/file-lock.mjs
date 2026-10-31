import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";

const waitArray = new Int32Array(new SharedArrayBuffer(4));
const removedNamespaces = new Set();
export function confirmNamespaceRemoved(name) { if (name !== hostname()) removedNamespaces.add(name); }

export function acquireDirectoryLock(lockPath, {
  label = "resource",
  timeoutMs = 5000,
  staleMs = 30000,
  metadata = {}
} = {}) {
  mkdirSync(dirname(lockPath), { recursive: true });
  const deadline = Date.now() + timeoutMs;
  const token = randomUUID();
  let lastOwner = null;

  while (Date.now() <= deadline) {
    try {
      mkdirSync(lockPath);
      const owner = ownerRecord(token, metadata);
      writeOwner(lockPath, owner);
      return lockHandle(lockPath, token, owner);
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      lastOwner = readOwner(lockPath);
      if (isStaleLock(lockPath, lastOwner, staleMs)) {
        rmSync(lockPath, { recursive: true, force: true });
        continue;
      }
      Atomics.wait(waitArray, 0, 0, 50);
    }
  }

  const detail = lastOwner?.session ? ` by session ${lastOwner.session}` : lastOwner?.ownerPid ? ` by process ${lastOwner.ownerPid}` : "";
  throw new Error(`${label} is locked${detail}`);
}

export function adoptDirectoryLock(lockPath, {
  label = "resource",
  expectedBrowserPid,
  expectedOwnerPid,
  metadata = {}
} = {}) {
  if (!isProcessAlive(Number(expectedBrowserPid))) throw new Error(`${label} browser process is not alive`);
  const guard = acquireDirectoryLock(`${lockPath}.adopt`, { label: `${label} adoption`, timeoutMs: 500 });
  try {
    const previous = readOwner(lockPath);
    if (previous?.ownerHostname !== hostname()) throw new Error(`${label} belongs to another process namespace`);
    if (!previous || Number(previous.browserPid) !== Number(expectedBrowserPid)) {
      throw new Error(`${label} ownership does not match the persisted browser`);
    }
    if (expectedOwnerPid !== undefined && Number(previous.ownerPid) !== Number(expectedOwnerPid)) {
      throw new Error(`${label} owner does not match the persisted runtime`);
    }
    if (Number(previous.ownerPid) !== process.pid && isProcessAlive(Number(previous.ownerPid))) {
      throw new Error(`${label} is still owned by a live process`);
    }
    const token = randomUUID();
    const owner = ownerRecord(token, { ...metadata, browserPid: Number(expectedBrowserPid) });
    writeOwner(lockPath, owner);
    return lockHandle(lockPath, token, owner);
  } finally {
    guard.release();
  }
}

export function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

function lockHandle(lockPath, token, owner) {
  let released = false;
  return {
    path: lockPath,
    owner,
    update(values = {}) {
      if (released) return;
      Object.assign(owner, values, { updatedAt: new Date().toISOString() });
      writeOwner(lockPath, owner);
    },
    release() {
      if (released) return;
      released = true;
      const current = readOwner(lockPath);
      if (current?.token === token) rmSync(lockPath, { recursive: true, force: true });
    }
  };
}

function ownerRecord(token, metadata) {
  const now = new Date().toISOString();
  return {
    token,
    ownerPid: process.pid,
    ownerHostname: hostname(),
    acquiredAt: now,
    updatedAt: now,
    ...metadata
  };
}

function writeOwner(lockPath, owner) {
  writeFileSync(join(lockPath, "owner.json"), `${JSON.stringify(owner, null, 2)}\n`, "utf8");
}

function readOwner(lockPath) {
  try {
    return JSON.parse(readFileSync(join(lockPath, "owner.json"), "utf8"));
  } catch {
    return null;
  }
}

function isStaleLock(lockPath, owner, staleMs) {
  if (owner) {
    if (owner.ownerHostname !== hostname()) return removedNamespaces.has(owner.ownerHostname);
    if (isProcessAlive(Number(owner.ownerPid)) || isProcessAlive(Number(owner.browserPid))) return false;
    return true;
  }
  // A disappearing lock is a concurrent release, not ownership of the path.
  // Removing it again could delete the next process's freshly acquired lock.
  if (!existsSync(lockPath)) return false;
  try {
    return Date.now() - statSync(lockPath).mtimeMs > staleMs;
  } catch {
    return false;
  }
}
