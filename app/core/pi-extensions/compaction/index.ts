import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { agentDir } from "../../paths.ts";
import {
  pinoryCompactionDefaults,
  readPinoryCompactionSettings,
  type PinoryCompactionSettings
} from "../../compaction-settings.ts";

type RuntimeState = {
  consecutiveFailures: number;
  consecutiveInvalid: number;
  paused: boolean;
  lastAttemptAt: number | null;
  lastSuccessAt: number | null;
  lastFailureAt: number | null;
  lastReason: string | null;
};

const runtimeStates = new Map<string, RuntimeState>();

export default function pinoryCompaction(pi: ExtensionAPI): void {
  pi.on("session_start", (_event, ctx) => {
    const sessionId = ctx.sessionManager.getSessionId();
    runtimeStates.set(sessionId, createRuntimeState());
  });

  pi.on("session_before_compact", (event, ctx) => {
    const sessionId = ctx.sessionManager.getSessionId();
    const config = readPinoryCompactionSettings(ctx.cwd, agentDir);
    const state = getRuntimeState(sessionId);
    state.lastReason = event.reason;
    if (event.reason !== "manual" && shouldPause(config, state)) {
      return { cancel: true };
    }
    state.lastAttemptAt = Date.now();
    return undefined;
  });

  pi.on("session_compact", (event, ctx) => {
    const sessionId = ctx.sessionManager.getSessionId();
    const state = getRuntimeState(sessionId);
    const tokensAfter = ctx.getContextUsage()?.tokens;
    const tokensBefore = event.compactionEntry.tokensBefore;
    const invalid = typeof tokensBefore === "number"
      && typeof tokensAfter === "number"
      && tokensAfter >= tokensBefore;
    state.lastSuccessAt = Date.now();
    state.lastFailureAt = null;
    state.consecutiveFailures = 0;
    state.consecutiveInvalid = invalid ? state.consecutiveInvalid + 1 : 0;
    if (event.reason === "manual") state.paused = false;
    else if (state.consecutiveInvalid >= readPinoryCompactionSettings(ctx.cwd, agentDir).maxConsecutiveInvalid) state.paused = true;
  });

  pi.on("session_compact_failed", (event, ctx) => {
    const sessionId = ctx.sessionManager.getSessionId();
    const state = getRuntimeState(sessionId);
    state.lastFailureAt = Date.now();
    state.consecutiveInvalid = 0;
    if (event.reason !== "manual") {
      state.consecutiveFailures += 1;
      const config = readPinoryCompactionSettings(ctx.cwd, agentDir);
      if (state.consecutiveFailures >= config.maxConsecutiveFailures) state.paused = true;
    } else {
      state.paused = false;
    }
  });

  pi.on("session_shutdown", (_event, ctx) => {
    runtimeStates.delete(ctx.sessionManager.getSessionId());
  });
}

export function getCompactionRuntimeState(sessionId: string): RuntimeState {
  return { ...getRuntimeState(sessionId) };
}

export function canRunAbsoluteCompaction(sessionId: string, cwd: string): boolean {
  const config = readPinoryCompactionSettings(cwd, agentDir);
  const state = getRuntimeState(sessionId);
  return !shouldPause(config, state);
}

function shouldPause(config: PinoryCompactionSettings, state: RuntimeState): boolean {
  if (state.paused) return true;
  if (state.lastFailureAt === null) return false;
  return Date.now() - state.lastFailureAt < config.failureCooldownMs;
}

function getRuntimeState(sessionId: string): RuntimeState {
  let state = runtimeStates.get(sessionId);
  if (!state) {
    state = createRuntimeState();
    runtimeStates.set(sessionId, state);
  }
  return state;
}

function createRuntimeState(): RuntimeState {
  return {
    consecutiveFailures: 0,
    consecutiveInvalid: 0,
    paused: false,
    lastAttemptAt: null,
    lastSuccessAt: null,
    lastFailureAt: null,
    lastReason: null
  };
}

export { pinoryCompactionDefaults };
