import { sleep } from "./timing.mjs";
import { setTimeout as delay } from "node:timers/promises";

export async function waitForPostcondition(sample, predicate, {
  timeoutMs = 3000,
  pollMs = 75,
  stableMs = 150,
  signal
} = {}) {
  const timeout = clamp(timeoutMs, 100, 300000, 3000);
  const interval = clamp(pollMs, 25, 1000, 75);
  const requiredStableMs = clamp(stableMs, 0, timeout, 150);
  const startedAt = performance.now();
  const deadline = startedAt + timeout;
  let matchedAt = null;
  let last = null;
  let samples = 0;
  let missingSamples = 0;

  while (true) {
    signal?.throwIfAborted();
    const current = await sample();
    signal?.throwIfAborted();
    samples += 1;
    if (current === null || current === undefined) missingSamples += 1;
    else last = current;

    if (current !== null && current !== undefined && predicate(current)) {
      matchedAt ??= performance.now();
      if (performance.now() - matchedAt >= requiredStableMs) {
        return {
          matched: true,
          value: current,
          waitedMs: performance.now() - startedAt,
          samples,
          missingSamples,
          stableMs: performance.now() - matchedAt
        };
      }
    } else {
      matchedAt = null;
    }

    const remainingMs = deadline - performance.now();
    if (remainingMs <= 0) break;
    if (!signal) await sleep(Math.min(interval, remainingMs));
    else try { await delay(Math.min(interval, remainingMs), undefined, { signal }); }
    catch (error) { signal.throwIfAborted(); throw error; }
  }

  return {
    matched: false,
    value: last,
    waitedMs: performance.now() - startedAt,
    samples,
    missingSamples,
    stableMs: matchedAt === null ? 0 : performance.now() - matchedAt
  };
}

export function createPostconditionError({
  action,
  condition,
  selector,
  locator,
  expected,
  before,
  result
}) {
  const diagnostics = {
    action: String(action ?? "").slice(0, 80),
    condition: String(condition ?? "").slice(0, 80),
    selector: String(selector ?? "").slice(0, 500),
    locator: cloneBounded(locator),
    expected: sanitizeState(expected),
    before: sanitizeState(before),
    last: sanitizeState(result?.value),
    waitedMs: nonNegativeInteger(result?.waitedMs),
    samples: nonNegativeInteger(result?.samples),
    missingSamples: nonNegativeInteger(result?.missingSamples),
    stableMs: nonNegativeInteger(result?.stableMs)
  };
  const error = new Error(`${diagnostics.action || "browser action"} postcondition ${diagnostics.condition || "state"} was not satisfied within ${diagnostics.waitedMs}ms; diagnostics=${JSON.stringify(diagnostics)}`);
  error.code = "BROWSER_POSTCONDITION_TIMEOUT";
  error.postconditionDiagnostics = diagnostics;
  return error;
}

function sanitizeState(value) {
  if (value === null || value === undefined || typeof value === "boolean" || typeof value === "number") return value ?? null;
  if (typeof value === "string") return value.slice(0, 300);
  if (Array.isArray(value)) return value.slice(0, 20).map(sanitizeState);
  if (typeof value !== "object") return String(value).slice(0, 300);
  return Object.fromEntries(Object.entries(value).slice(0, 20).map(([key, item]) => [String(key).slice(0, 80), sanitizeState(item)]));
}

function cloneBounded(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  try {
    const serialized = JSON.stringify(value);
    if (serialized.length <= 2000) return JSON.parse(serialized);
    return { truncated: true, preview: serialized.slice(0, 1800) };
  } catch {
    return null;
  }
}

function nonNegativeInteger(value) {
  return Math.max(0, Math.round(Number(value) || 0));
}

function clamp(value, minimum, maximum, fallback) {
  const number = Number(value);
  return Math.max(minimum, Math.min(maximum, Number.isFinite(number) ? number : fallback));
}
