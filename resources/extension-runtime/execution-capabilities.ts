/** One capability vocabulary for the host, SDK and isolated extension workers. */
export const EXECUTION_CAPABILITIES = [
  "browser-control", "file-read", "file-write", "file-sharing", "command-execute", "network-access",
  "mcp-start", "mcp-invoke", "plugin-run", "app-run", "credential-use",
  "agent-invoke", "codemode", "process-management",
] as const;

export type ExecutionCapability = typeof EXECUTION_CAPABILITIES[number];

export function isExecutionCapability(value: unknown): value is ExecutionCapability {
  return typeof value === "string" && (EXECUTION_CAPABILITIES as readonly string[]).includes(value);
}
