import type { ExecutionRequest } from "./execution-policy.ts";

export function stdioMcpStart(command: string | undefined) {
  return { capability: "mcp-start", source: "mcp", operation: "stdio.start",
    resourceKind: "command", resource: command, command } as const satisfies Partial<ExecutionRequest>;
}

export function mcpToolInvocation(server: string | undefined, name: string) {
  return { capability: "mcp-invoke", source: "mcp", operation: `tools/call:${name}`,
    resourceKind: "mcp", resource: server ?? "mcp-server" } as const satisfies Partial<ExecutionRequest>;
}
