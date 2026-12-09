import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Unsafe } from "typebox";
import type { HostMcpConnection, McpCallOptions } from "./mcp-client.ts";
import type { UiMcpToolConfig } from "./types.ts";

export type McpToolSource = {
  toolPrefix: string;
  pluginId: string;
  pluginName: string;
  serverName: string;
  config: { toolLoading?: "eager" | "deferred" };
};
export function mcpToolPrefix(kind: string, extensionId: string, serverName: string) {
  const segment = (value: string) => value.trim().replace(/[^a-z0-9_]+/gi, "_").replace(/^_+|_+$/g, "") || "server";
  return `mcp__${kind}__${segment(extensionId)}__${segment(serverName)}__`;
}
export function qualifiedMcpToolName(plan: McpToolSource, name: string) {
  return plan.toolPrefix + (name.trim().replace(/[^a-z0-9_]+/gi, "_").replace(/^_+|_+$/g, "") || "tool");
}

/** Protocol metadata is normalized once, for either execution environment. */
export async function listMcpToolMetadata(connection: HostMcpConnection, options?: McpCallOptions): Promise<UiMcpToolConfig[]> {
  const raw = await connection.listTools(options);
  if (raw.length > 512 || Buffer.byteLength(JSON.stringify(raw)) > 512 * 1024)
    throw new Error("扩展工具清单超出限制");
  return raw.map(({ name, title, description, inputSchema, _meta, outputSchema, annotations }) => ({
    name,
    title: typeof title === "string" ? title : undefined,
    description: typeof description === "string" ? description : undefined,
    inputSchema: inputSchema as UiMcpToolConfig["inputSchema"],
    _meta, outputSchema, annotations,
  })).sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
}
/** All MCP transports expose the same model-facing tools, independent of where they execute. */
export function describeMcpTool(plan: McpToolSource, tool: { name: string; title?: string; description?: string;
  inputSchema: unknown }): Omit<ToolDefinition, "execute"> {
  return {
    name: qualifiedMcpToolName(plan, tool.name),
    label: tool.title ?? tool.name,
    description: tool.description ?? `MCP tool ${tool.name} from ${plan.serverName}`,
    exposure: plan.config.toolLoading === "deferred" ? "deferred" : "direct",
    namespace: { name: plan.toolPrefix.replace(/__$/, ""), aliases: [plan.pluginId, plan.serverName, plan.pluginName],
      description: `Tools from ${plan.pluginId} / ${plan.serverName}` },
    outputSchema: Unsafe({ type: "object", properties: { content: { type: "array", items: { type: "object" } },
      structuredContent: {}, isError: { type: "boolean" } }, required: ["content"], additionalProperties: true }),
    parameters: Unsafe(tool.inputSchema && typeof tool.inputSchema === "object" && !Array.isArray(tool.inputSchema)
      ? tool.inputSchema as Record<string, unknown> : { type: "object", properties: {} }),
  };
}
