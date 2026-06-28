import type * as MammothModule from "mammoth";
import type * as PiAiModule from "@earendil-works/pi-ai";
import type * as PiCodingAgentModule from "@earendil-works/pi-coding-agent";
import type * as McpCacheModule from "../core/mcp-cache.ts";
import type * as McpPlanModule from "../core/mcp-plan.ts";
import type * as ResourcePolicyModule from "../core/resource-policy.ts";
import type * as RpcManagerModule from "../core/rpc-manager.ts";
import type * as SessionReaderModule from "../core/session-reader.ts";

let mammothPromise: Promise<typeof MammothModule> | undefined;
let piAiPromise: Promise<typeof PiAiModule> | undefined;
let piCodingAgentPromise: Promise<typeof PiCodingAgentModule> | undefined;
let mcpCachePromise: Promise<typeof McpCacheModule> | undefined;
let mcpPlanPromise: Promise<typeof McpPlanModule> | undefined;
let resourcePolicyPromise: Promise<typeof ResourcePolicyModule> | undefined;
let rpcManagerPromise: Promise<typeof RpcManagerModule> | undefined;
let sessionReaderPromise: Promise<typeof SessionReaderModule> | undefined;
let preloadFoundationPromise: Promise<void> | undefined;
let preloadRuntimePromise: Promise<void> | undefined;
const preloadGapMs = 700;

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

export function preloadRuntime(): void {
  void preloadRuntimeReady();
}

export function preloadFoundationReady(): Promise<void> {
  if (!preloadFoundationPromise) {
    preloadFoundationPromise = preloadRuntimeModules([
      ["@earendil-works/pi-ai", loadPiAi],
      ["@earendil-works/pi-coding-agent", loadPiCodingAgent]
    ]);
  }
  return preloadFoundationPromise;
}

export function preloadRuntimeReady(): Promise<void> {
  if (preloadRuntimePromise) return preloadRuntimePromise;

  preloadRuntimePromise = preloadFoundationReady()
    .then(() => delay(preloadGapMs))
    .then(() => preloadRuntimeModules([
      ["resource-policy", loadResourcePolicy],
      ["rpc-manager", loadRpcManager],
      ["session-reader", loadSessionReader]
    ]));
  return preloadRuntimePromise;
}

async function preloadRuntimeModules(modules: Array<[string, () => Promise<unknown>]>): Promise<void> {
  for (const [name, load] of modules) {
    try {
      await load();
    } catch (error) {
      console.warn(`[PiAgentUI] runtime preload failed: ${name}: ${formatRuntimeLoadError(error)}`);
    }
    await delay(preloadGapMs);
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref();
  });
}

function formatRuntimeLoadError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
