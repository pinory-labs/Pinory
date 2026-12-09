import { createExtensionAuthorizer } from "../extension-authorization.ts";
import { mcpToolInvocation, stdioMcpStart } from "../mcp-operation.ts";
import { agentDir } from "../paths.ts";
import { withSecurityContext } from "../security/context.ts";
import type { AuthorizedExecution } from "../security/runner.ts";
import type { BotStdioMcpSource } from "./capabilities.ts";

/** Match the source Agent's approval target. The resulting host permissions
 * are never given to the worker: its filesystem and network stay isolated. */
export function botStdioMcpAuthorization(projectDir: string, source: BotStdioMcpSource) {
  let authorize: ReturnType<typeof createExtensionAuthorizer> | undefined;
  let starting: Promise<AuthorizedExecution> | undefined;
  return (signal: AbortSignal, toolName?: string) => withSecurityContext({ projectDir, agentId: source.agentId, signal }, async () => {
    signal.throwIfAborted();
    authorize ??= createExtensionAuthorizer({ cwd: projectDir, agentDir, extensionId: source.extensionId,
      extensionKind: source.kind, expectedPath: source.path });
    const common = { projectDir, background: true, waitTimeoutMs: 0, signal } as const;
    const options = { deferWhenUnapproved: false };
    const start = await (starting ??= authorize({ ...common, ...stdioMcpStart(source.command), constraints: { network: "deny" } }, options)
      .catch(error => { starting = undefined; throw error; }));
    signal.throwIfAborted();
    if (toolName !== undefined) await authorize({ ...common, ...mcpToolInvocation(source.command, toolName),
      parentRequestId: start.request.principal.requestId, chain: start.request.principal.chain,
      constraints: start.result.snapshot.effectiveConstraints }, options);
  });
}
