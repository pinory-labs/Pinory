export const appMcpProtocolVersion = "2026-07-28" as const;

/** This is an admission rule for App connections, independent of plugin compatibility. */
export function assertAppMcpConfig(config: { protocolVersion?: string; transport: string }): void {
  if (config.protocolVersion !== appMcpProtocolVersion || !["stdio", "streamable-http"].includes(config.transport)) {
    throw new Error(`App MCP requires ${appMcpProtocolVersion} over stdio or Streamable HTTP; legacy versions and fallback are rejected`);
  }
}
export function modelVisibleMcpTool(tool: { _meta?: Record<string, unknown> }): boolean {
  const ui = tool._meta?.ui as { visibility?: string[] } | undefined;
  return !Array.isArray(ui?.visibility) || ui.visibility.includes("model");
}
export function appVisibleMcpTool(tool: { _meta?: Record<string, unknown> }): boolean {
  const ui = tool._meta?.ui as { visibility?: string[] } | undefined;
  return !Array.isArray(ui?.visibility) || ui.visibility.includes("app");
}
