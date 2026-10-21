import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

type RuntimeState = {
  consecutiveFailures: number;
  consecutiveInvalid: number;
  paused: boolean;
  lastAttemptAt: number | null;
  lastSuccessAt: number | null;
  lastFailureAt: number | null;
  lastReason: string | null;
  retryAt: number;
  model: string | null;
};

const runtimeStates = new Map<string, RuntimeState>();

export default function pinoryCompaction(pi: ExtensionAPI): void {
  pi.on("session_start", (_event, ctx) => {
    const sessionId = ctx.sessionManager.getSessionId();
    runtimeStates.set(sessionId, createRuntimeState());
  });

  pi.on("session_before_compact", (event, ctx) => {
    const sessionId = ctx.sessionManager.getSessionId();
    const state = getRuntimeState(sessionId);
    const model = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : null;
    if (model !== state.model) Object.assign(state, createRuntimeState(), { model });
    state.lastReason = event.reason;
    if (event.reason !== "manual" && Date.now() < state.retryAt) {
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
    state.retryAt = invalid && event.reason !== "manual" ? Date.now() + retryDelay(state.consecutiveInvalid) : 0;
    state.paused = Date.now() < state.retryAt;
  });

  pi.on("session_compact_failed", (event, ctx) => {
    const sessionId = ctx.sessionManager.getSessionId();
    const state = getRuntimeState(sessionId);
    state.lastFailureAt = Date.now();
    state.consecutiveInvalid = 0;
    if (event.reason !== "manual") {
      state.consecutiveFailures += 1;
      state.retryAt = Date.now() + retryDelay(state.consecutiveFailures);
      state.paused = true;
    } else {
      state.paused = false;
      state.retryAt = 0;
    }
  });

  pi.on("session_shutdown", (_event, ctx) => {
    runtimeStates.delete(ctx.sessionManager.getSessionId());
  });
}

export function getCompactionRuntimeState(sessionId: string): RuntimeState {
  const state = getRuntimeState(sessionId);
  return { ...state, paused: Date.now() < state.retryAt };
}

function retryDelay(failures: number): number {
  return Math.min(120_000, 30_000 * 2 ** Math.min(2, Math.max(0, failures - 1)));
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
    lastReason: null,
    retryAt: 0,
    model: null
  };
}
