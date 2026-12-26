import type * as PiAiModule from "@earendil-works/pi-ai";
import type * as PiCodingAgentModule from "@earendil-works/pi-coding-agent";
import type * as McpCacheModule from "./mcp-cache.ts";
import type * as McpPlanModule from "./mcp-plan.ts";
import type * as ResourcePolicyModule from "./resource-policy.ts";
import type * as RpcManagerModule from "./rpc-manager.ts";
import type * as SessionReaderModule from "./session-reader.ts";

let piAiPromise: Promise<typeof PiAiModule> | undefined;
let piCodingAgentPromise: Promise<typeof PiCodingAgentModule> | undefined;
let piModelRuntimePromise: Promise<Pick<typeof PiCodingAgentModule, "ModelRuntime">> | undefined;
let mcpCachePromise: Promise<typeof McpCacheModule> | undefined;
let mcpPlanPromise: Promise<typeof McpPlanModule> | undefined;
let resourcePolicyPromise: Promise<typeof ResourcePolicyModule> | undefined;
let rpcManagerPromise: Promise<typeof RpcManagerModule> | undefined;
let rpcManagerReady: typeof RpcManagerModule | undefined;
let sessionReaderPromise: Promise<typeof SessionReaderModule> | undefined;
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

/** Keep browsing and configuring models independent of the Agent and CLI. */
export function loadPiModelRuntime(): Promise<Pick<typeof PiCodingAgentModule, "ModelRuntime">> {
  return piModelRuntimePromise ??= importPiModelRuntime().catch(error => {
    piModelRuntimePromise = undefined;
    throw error;
  });
}

async function importPiModelRuntime(): Promise<Pick<typeof PiCodingAgentModule, "ModelRuntime">> {
  const root = import.meta.resolve("@earendil-works/pi-coding-agent");
  const entry = new URL("./core/model-runtime.js", root).href;
  try {
    const module = await import(entry) as Partial<Pick<typeof PiCodingAgentModule, "ModelRuntime">>;
    if (typeof module.ModelRuntime === "function") return { ModelRuntime: module.ModelRuntime };
  } catch (error) {
    const missing = error as NodeJS.ErrnoException & { url?: string };
    if (missing.code !== "ERR_MODULE_NOT_FOUND" || missing.url !== entry) throw error;
  }
  return loadPiCodingAgent();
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
    rpcManagerPromise = import("./rpc-manager.ts").then(module => rpcManagerReady = module).catch((error: unknown) => {
      rpcManagerPromise = undefined;
      throw error;
    });
  }
  return rpcManagerPromise;
}

export function loadedRpcManager(): Promise<typeof RpcManagerModule> | undefined {
  return rpcManagerPromise;
}

/** History can show persisted data while the Agent runtime is still loading. */
export function readyRpcManager(): typeof RpcManagerModule | undefined {
  return rpcManagerReady;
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
