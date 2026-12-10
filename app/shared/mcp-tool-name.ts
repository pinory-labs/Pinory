const segment = (value: string, fallback: string) =>
  value.trim().replace(/[^a-z0-9_]+/gi, "_").replace(/^_+|_+$/g, "") || fallback;

export function mcpToolPrefix(kind: string, extensionId: string, serverName: string) {
  return `mcp__${kind}__${segment(extensionId, "server")}__${segment(serverName, "server")}__`;
}

export function qualifiedMcpToolName(plan: { toolPrefix: string }, name: string) {
  return plan.toolPrefix + segment(name, "tool");
}
