import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { resourcesDir } from "../paths.ts";
import type { McpServerPlan } from "../mcp-plan.ts";
import type { UiMcpToolConfig } from "../types.ts";

export const browserRoot = join(resourcesDir, "browser");
let schemas: UiMcpToolConfig[] | undefined;
export function coreBrowserTools(): UiMcpToolConfig[] {
  return schemas ??= JSON.parse(readFileSync(join(browserRoot, "tools.json"), "utf8"));
}
export function coreBrowserPlan(cwd: string, projectId?: string): McpServerPlan {
  return { coreService: "browser", projectPath: resolve(cwd), projectId,
    pluginId: "pi-browser-automation", pluginName: "Pinory 浏览器", pluginPath: browserRoot,
    pluginVersion: "1", manifestFingerprint: "pinory-browser-v1", serverName: "browser",
    toolPrefix: "mcp__pi_browser_automation__browser__",
    config: { transport: "stdio", command: "node", args: ["mcp/server.mjs"], cwd: browserRoot,
      toolLoading: "deferred", tools: coreBrowserTools(), requestTimeoutMs: 120000,
      toolTimeouts: { workflow_replay: 3660000, workflow_resume: 3660000, fingerprint_seed_search: 600000, canvas_consistency_probe: 600000 },
      connectionTimeoutMs: 30000, idleTimeoutMs: 0 }
  };
}
