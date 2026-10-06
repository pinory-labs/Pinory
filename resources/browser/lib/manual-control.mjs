import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { paths } from "./paths.mjs";
import { assertSessionName, ensureDataDirs, readJson, withDataLock, writeJson } from "./storage.mjs";

const manualLeaseTtlMs = 90000;
const agentQuietWindowMs = 1500;
const agentMarkRefreshMs = 500;
const recentAgentMarks = new Map();

export function readManualControlLease(session, now = Date.now()) {
  assertSessionName(session);
  const state = readControlState(session);
  return activeManualLease(state, now);
}

export function acquireManualControl(session, owner, now = Date.now()) {
  assertOwner(owner);
  return withControlLock(() => {
    const state = readControlState(session);
    const existing = activeManualLease(state, now);
    // Hermes takeover replaces another viewer; the server lease decides input ownership.
    if (Number(state.agentActiveUntil) > now) throw controlError("Agent browser input is still active; retry after it becomes idle");
    const lease = {
      epoch: Number(state.epoch ?? 0) + (existing?.owner === owner ? 0 : 1),
      owner,
      acquiredAt: existing?.acquiredAt ?? new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(),
      expiresAt: now + manualLeaseTtlMs
    };
    writeControlState(session, { version: 1, epoch: Number(state.epoch ?? 0) + (existing?.owner === owner ? 0 : 1), manual: lease, agentActiveUntil: 0 });
    return publicLease(lease, owner, now);
  });
}

export function renewManualControl(session, owner, now = Date.now()) {
  assertOwner(owner);
  return withControlLock(() => {
    const state = readControlState(session);
    const existing = activeManualLease(state, now);
    if (!existing || existing.owner !== owner) throw controlError("manual control lease is no longer active");
    const lease = { ...existing, updatedAt: new Date(now).toISOString(), expiresAt: now + manualLeaseTtlMs };
    writeControlState(session, { version: 1, epoch: Number(state.epoch ?? 0) + (existing?.owner === owner ? 0 : 1), manual: lease, agentActiveUntil: 0 });
    return publicLease(lease, owner, now);
  });
}

export function releaseManualControl(session, owner, { force = false, now = Date.now(), targetId } = {}) {
  assertSessionName(session);
  assertOwner(owner);
  return withControlLock(() => {
    const state = readControlState(session);
    const existing = activeManualLease(state, now);
    if (existing && existing.owner !== owner && !force) throw controlError("manual control lease belongs to another panel");
    const handoff = normalizeTargetId(targetId) ? { targetId: normalizeTargetId(targetId), releasedAt: new Date(now).toISOString() } : null;
    if (handoff) writeControlState(session, { version: 1, epoch: Number(state.epoch ?? 0) + 1, manual: null, agentActiveUntil: 0, handoff });
    else writeControlState(session, { version: 1, epoch: Number(state.epoch ?? 0) + 1, manual: null, agentActiveUntil: 0 });
    return { active: false, heldByCurrentPanel: false };
  });
}

export function readControlHandoff(session) {
  assertSessionName(session);
  const targetId = normalizeTargetId(readControlState(session)?.handoff?.targetId);
  return targetId ? { targetId } : null;
}

export function clearControlHandoff(session) {
  assertSessionName(session);
  withControlLock(() => {
    const state = readControlState(session);
    if (!state.handoff) return;
    writeControlState(session, { ...state, handoff: null });
  });
}

export function manualControlStatus(session, owner, now = Date.now()) {
  assertSessionName(session);
  const state = readControlState(session), lease = activeManualLease(state, now);
  return lease ? { ...publicLease(lease, owner, now), epoch: Number(state.epoch ?? 0) } : { active: false, heldByCurrentPanel: false, epoch: Number(state.epoch ?? 0) };
}

export function noteAgentBrowserInput(session, now = Date.now()) {
  assertSessionName(session);
  const lastMark = recentAgentMarks.get(session) ?? 0;
  if (now - lastMark < agentMarkRefreshMs) return;
  withControlLock(() => {
    const state = readControlState(session);
    const lease = activeManualLease(state, now);
    if (lease) throw controlError("manual browser control is active; return control to the Agent before using browser tools");
    writeControlState(session, { version: 1, epoch: Number(state.epoch ?? 0), manual: null, agentActiveUntil: now + agentQuietWindowMs, handoff: state.handoff ?? null });
  });
  recentAgentMarks.set(session, now);
}

export function clearControlState(session) {
  assertSessionName(session);
  recentAgentMarks.delete(session);
  withControlLock(() => removeControlState(session));
}

export function isAgentMutationMethod(method) {
  return method.startsWith("Input.") || [
    "DOM.setFileInputFiles",
    "Page.bringToFront",
    "Page.handleJavaScriptDialog",
    "Page.navigate",
    "Page.reload",
    "Page.goBack",
    "Page.goForward"
  ].includes(method);
}

function readControlState(session) {
  const file = controlStatePath(session);
  if (!existsSync(file)) return { version: 1, epoch: 0, manual: null, agentActiveUntil: 0 };
  try { const value = JSON.parse(readFileSync(file, "utf8")); if (value.version !== 1 || !("manual" in value)) throw new Error(); return value; }
  catch { throw controlError("browser control lease is unreadable; Agent access denied"); }
}

function writeControlState(session, state) {
  ensureDataDirs();
  writeJson(controlStatePath(session), state);
}

function removeControlState(session) {
  rmSync(controlStatePath(session), { force: true });
}

function controlStatePath(session) {
  assertSessionName(session);
  return join(paths.controlDir, `${session}.json`);
}

function activeManualLease(state, now) {
  const lease = state?.manual;
  if (!lease || typeof lease.owner !== "string" || !Number.isFinite(Number(lease.expiresAt))) return null;
  if (Number(lease.expiresAt) <= now) return null;
  return { ...lease, expiresAt: Number(lease.expiresAt) };
}

function publicLease(lease, owner, now) {
  return {
    active: true,
    epoch: lease.epoch ?? 0,
    heldByCurrentPanel: lease.owner === owner,
    expiresInMs: Math.max(0, lease.expiresAt - now),
    acquiredAt: lease.acquiredAt
  };
}

function withControlLock(action) {
  ensureDataDirs();
  return withDataLock(paths.controlLockDir, "browser control transition", action, { timeoutMs: 1000 });
}

function normalizeTargetId(value) {
  const targetId = String(value ?? "");
  return /^[a-fA-F0-9]{8,64}$/.test(targetId) ? targetId : null;
}

function assertOwner(owner) {
  if (typeof owner !== "string" || owner.length < 1 || owner.length > 256 || /[\0\r\n]/.test(owner)) {
    throw new Error("invalid manual control owner");
  }
}

function controlError(message) {
  const error = new Error(message);
  error.code = "MANUAL_CONTROL_ACTIVE";
  return error;
}

// Hermes tool fence: protect reads as well as writes and reject stale results after handover.
export function assertAgentControl(session, expectedEpoch) {
 const value = readControlState(session);
 if (activeManualLease(value, Date.now()) || expectedEpoch !== undefined && expectedEpoch !== Number(value.epoch ?? 0)) throw controlError("manual browser control changed; return control before continuing");
 return Number(value.epoch ?? 0);
}
