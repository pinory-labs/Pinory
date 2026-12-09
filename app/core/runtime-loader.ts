import type * as PiAiModule from "@earendil-works/pi-ai";
import type * as PiCodingAgentModule from "@earendil-works/pi-coding-agent";
import type * as McpCacheModule from "./mcp-cache.ts";
import type * as McpPlanModule from "./mcp-plan.ts";
import type * as ResourcePolicyModule from "./resource-policy.ts";
import type * as RpcManagerModule from "./rpc-manager.ts";
import type * as SessionReaderModule from "./session-reader.ts";

let piAiPromise: Promise<typeof PiAiModule> | undefined;
let piCodingAgentPromise: Promise<typeof PiCodingAgentModule> | undefined;
let mcpCachePromise: Promise<typeof McpCacheModule> | undefined;
let mcpPlanPromise: Promise<typeof McpPlanModule> | undefined;
let resourcePolicyPromise: Promise<typeof ResourcePolicyModule> | undefined;
let rpcManagerPromise: Promise<typeof RpcManagerModule> | undefined;
let sessionReaderPromise: Promise<typeof SessionReaderModule> | undefined;
let preloadFoundationPromise: Promise<void> | undefined;
let preloadRuntimePromise: Promise<void> | undefined;
// Give the first request a small scheduling window, then load independent
// runtime modules together. Per-module sleeps made background readiness take
// several seconds without reducing any observable contention.
const preloadGapMs = 100;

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
    mcpCachePromise = import("./mcp-cache.ts").catch((error: unknown) => {
      mcpCachePromise = undefined;
      throw error;
    });
  }
  return mcpCachePromise;
}

export function loadMcpPlan(): Promise<typeof McpPlanModule> {
  if (!mcpPlanPromise) {
    mcpPlanPromise = import("./mcp-plan.ts").catch((error: unknown) => {
      mcpPlanPromise = undefined;
      throw error;
    });
  }
  return mcpPlanPromise;
}

export function loadResourcePolicy(): Promise<typeof ResourcePolicyModule> {
  if (!resourcePolicyPromise) {
    resourcePolicyPromise = import("./resource-policy.ts").catch((error: unknown) => {
      resourcePolicyPromise = undefined;
      throw error;
    });
  }
  return resourcePolicyPromise;
}

export function loadRpcManager(): Promise<typeof RpcManagerModule> {
  if (!rpcManagerPromise) {
    rpcManagerPromise = import("./rpc-manager.ts").catch((error: unknown) => {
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
    sessionReaderPromise = import("./session-reader.ts").catch((error: unknown) => {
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
  await Promise.all(modules.map(async ([name, load]) => {
    try {
      await load();
    } catch (error) {
      console.warn(`[Pinory] runtime preload failed: ${name}: ${formatRuntimeLoadError(error)}`);
    }
  }));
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
