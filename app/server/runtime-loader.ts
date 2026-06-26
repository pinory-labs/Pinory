import type * as MammothModule from "mammoth";
import type * as PiAiModule from "@earendil-works/pi-ai";
import type * as PiCodingAgentModule from "@earendil-works/pi-coding-agent";
import type * as McpCacheModule from "../core/mcp-cache.ts";
import type * as McpPlanModule from "../core/mcp-plan.ts";
import type * as ResourcePolicyModule from "../core/resource-policy.ts";
import type * as RpcManagerModule from "../core/rpc-manager.ts";
import type * as SessionReaderModule from "../core/session-reader.ts";
import type * as TaskDraftModule from "../core/task-draft.ts";
import type * as PiChannelsModule from "../../resources/extensions/pi-channels/index.ts";

let mammothPromise: Promise<typeof MammothModule> | undefined;
let piAiPromise: Promise<typeof PiAiModule> | undefined;
let piCodingAgentPromise: Promise<typeof PiCodingAgentModule> | undefined;
let mcpCachePromise: Promise<typeof McpCacheModule> | undefined;
let mcpPlanPromise: Promise<typeof McpPlanModule> | undefined;
let resourcePolicyPromise: Promise<typeof ResourcePolicyModule> | undefined;
let rpcManagerPromise: Promise<typeof RpcManagerModule> | undefined;
let sessionReaderPromise: Promise<typeof SessionReaderModule> | undefined;
let taskDraftPromise: Promise<typeof TaskDraftModule> | undefined;
let piChannelsPromise: Promise<typeof PiChannelsModule> | undefined;
let preloadStarted = false;

export function loadMammoth(): Promise<typeof MammothModule> {
  if (!mammothPromise) {
    mammothPromise = import("mammoth").catch((error: unknown) => {
      mammothPromise = undefined;
      throw error;
    });
  }
  return mammothPromise;
}

export function loadPiAi(): Promise<typeof PiAiModule> {
  if (!piAiPromise) {
    piAiPromise = import("@earendil-works/pi-ai").catch((error: unknown) => {
      piAiPromise = undefined;
      throw error;
    });
  }
  return piAiPromise;
}

export function loadPiCodingAgent(): Promise<typeof PiCodingAgentModule> {
  if (!piCodingAgentPromise) {
    piCodingAgentPromise = import("@earendil-works/pi-coding-agent").catch((error: unknown) => {
      piCodingAgentPromise = undefined;
      throw error;
    });
  }
  return piCodingAgentPromise;
}

export function loadMcpCache(): Promise<typeof McpCacheModule> {
  if (!mcpCachePromise) {
    mcpCachePromise = import("../core/mcp-cache.ts").catch((error: unknown) => {
      mcpCachePromise = undefined;
      throw error;
    });
  }
  return mcpCachePromise;
}

export function loadMcpPlan(): Promise<typeof McpPlanModule> {
  if (!mcpPlanPromise) {
    mcpPlanPromise = import("../core/mcp-plan.ts").catch((error: unknown) => {
      mcpPlanPromise = undefined;
      throw error;
    });
  }
  return mcpPlanPromise;
}

export function loadResourcePolicy(): Promise<typeof ResourcePolicyModule> {
  if (!resourcePolicyPromise) {
    resourcePolicyPromise = import("../core/resource-policy.ts").catch((error: unknown) => {
      resourcePolicyPromise = undefined;
      throw error;
    });
  }
  return resourcePolicyPromise;
}

export function loadRpcManager(): Promise<typeof RpcManagerModule> {
  if (!rpcManagerPromise) {
    rpcManagerPromise = import("../core/rpc-manager.ts").catch((error: unknown) => {
      rpcManagerPromise = undefined;
      throw error;
    });
  }
  return rpcManagerPromise;
}

export function loadedRpcManager(): Promise<typeof RpcManagerModule> | undefined {
  return rpcManagerPromise;
}

export function loadSessionReader(): Promise<typeof SessionReaderModule> {
  if (!sessionReaderPromise) {
    sessionReaderPromise = import("../core/session-reader.ts").catch((error: unknown) => {
      sessionReaderPromise = undefined;
      throw error;
    });
  }
  return sessionReaderPromise;
}

export function loadTaskDraft(): Promise<typeof TaskDraftModule> {
  if (!taskDraftPromise) {
    taskDraftPromise = import("../core/task-draft.ts").catch((error: unknown) => {
      taskDraftPromise = undefined;
      throw error;
    });
  }
  return taskDraftPromise;
}

export function loadPiChannels(): Promise<typeof PiChannelsModule> {
  if (!piChannelsPromise) {
    piChannelsPromise = import("../../resources/extensions/pi-channels/index.ts").catch((error: unknown) => {
      piChannelsPromise = undefined;
      throw error;
    });
  }
  return piChannelsPromise;
}

export function loadedPiChannels(): Promise<typeof PiChannelsModule> | undefined {
  return piChannelsPromise;
}

export function preloadRuntime(): void {
  if (preloadStarted) return;
  preloadStarted = true;

  const modules: Array<[string, Promise<unknown>]> = [
    ["@earendil-works/pi-ai", loadPiAi()],
    ["@earendil-works/pi-coding-agent", loadPiCodingAgent()],
    ["rpc-manager", loadRpcManager()],
    ["session-reader", loadSessionReader()],
    ["resource-policy", loadResourcePolicy()]
  ];

  for (const [name, promise] of modules) {
    promise.catch((error: unknown) => {
      console.warn(`[PiAgentUI] runtime preload failed: ${name}: ${formatRuntimeLoadError(error)}`);
    });
  }
}

function formatRuntimeLoadError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
