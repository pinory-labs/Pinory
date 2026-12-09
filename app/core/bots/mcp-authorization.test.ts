import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createExtensionAuthorizer } from "../extension-authorization.ts";
import { mcpToolInvocation, stdioMcpStart } from "../mcp-operation.ts";
import { agentDir } from "../paths.ts";
import { writeProjectRuntimeSettings } from "../project-settings.ts";
import { flushSecurityAuditLogs } from "../security/audit.ts";
import { clearSecurityRuntime, getSecurityRuntime } from "../security/runtime.ts";
import { writeSourcePermission } from "../security/source-permissions.ts";
import { botStdioMcpAuthorization } from "./mcp-authorization.ts";

test("Bot stdio tools use source Agent grants and do not create approvals of their own", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-bot-mcp-approval-"));
  const extensionId = "stdio-permission-fixture", kind = "plugin";
  const path = join(projectDir, ".pi", "extensions", extensionId);
  try {
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "plugin.json"), JSON.stringify({ id: extensionId }));
    writeFileSync(join(projectDir, ".pi", "settings.json"), JSON.stringify({ plugins: { entries: { [extensionId]: { enabled: true } } } }));
    writeProjectRuntimeSettings(projectDir, { executionMode: "project-isolated", approvalMode: "manual" });
    const { approvals } = getSecurityRuntime(projectDir);
    const command = "node", signal = AbortSignal.timeout(5000);
    const bot = botStdioMcpAuthorization(projectDir, { path, kind, extensionId, agentId: "source", command });
    await assert.rejects(bot(signal), /没有匹配的已保存授权/);
    assert.equal(approvals.list().length, 0);
    assert.equal(approvals.deferred().length, 0);

    const authorize = createExtensionAuthorizer({ cwd: projectDir, agentDir, extensionId, extensionKind: kind });
    const grant = async (operation: ReturnType<typeof stdioMcpStart> | ReturnType<typeof mcpToolInvocation>) => {
      const foreground = authorize({ projectDir, ...operation, signal });
      assert.equal(approvals.list().length, 1);
      approvals.approve(approvals.list()[0]!.id, "project");
      await foreground;
    };
    await grant(stdioMcpStart(command));
    await bot(signal);
    // The existing UI saves this as an extension's tool category grant.
    // It intentionally covers both its service startup and tool calls.
    await bot(signal, "report");
    assert.equal(approvals.deferred().length, 0);

    writeSourcePermission(projectDir, { kind, id: extensionId }, "external-tools", "deny");
    await assert.rejects(bot(signal, "report"), /安全策略阻止/);
    await assert.rejects(authorize({ projectDir, ...mcpToolInvocation(command, "report"), signal }), /安全策略阻止/);
  } finally {
    clearSecurityRuntime(projectDir);
    await flushSecurityAuditLogs();
    rmSync(projectDir, { recursive: true, force: true });
  }
});
