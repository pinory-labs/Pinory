import { flushSecurityAuditLogs } from "./security/audit.ts";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createExtensionHostApi } from "./extension-host-api.ts";
import { writeProjectRuntimeSettings } from "./project-settings.ts";
import { clearSecurityRuntime, getSecurityRuntime } from "./security/runtime.ts";
import { withSecurityContext } from "./security/context.ts";
import { setSourcePermission } from "./security/permission-settings.ts";

async function waitForApproval(runtime: ReturnType<typeof getSecurityRuntime>, operation: string) {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    const approval = runtime.approvals.list().find(item => item.request.operation === operation);
    if (approval) return approval;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

function install(projectDir: string, id: string, kind: "plugin" | "app" = "plugin") {
  const dir = join(projectDir, ".pi", kind === "app" ? "apps" : "extensions", id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${kind}.json`), JSON.stringify({ id, name: id, ...(kind === "app" ? { mcp: { servers: { main: { transport: "streamable-http", protocolVersion: "2026-07-28", url: "http://localhost/mcp" } } }, apps: [{ id: "main", label: id, entry: "ui.html", instanceScope: "project", server: "main", resourceUri: "ui://fixture/main.html" }] } : {}) }));
  writeFileSync(join(dir, "ui.html"), "<html></html>");
  writeFileSync(join(projectDir, ".pi", "settings.json"), JSON.stringify({ [kind === "app" ? "apps" : "plugins"]: { entries: { [id]: { enabled: true } } } }));
}

test("plugin host approvals keep plugin identity and the inherited caller chain", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-plugin-identity-"));
  try {
    install(projectDir, "example-plugin");
    writeProjectRuntimeSettings(projectDir, { executionMode: "host-unrestricted", approvalMode: "manual" });
    const host = createExtensionHostApi({ extensionId: "example-plugin", cwd: projectDir });
    const runtime = getSecurityRuntime(projectDir);
    const pending = withSecurityContext({ projectDir, chain: [{ kind: "runtime", id: "parent-runtime" }] },
      () => host.security.enforceExecution({ capability: "command-execute", source: "plugin", command: "node --version" }));
    const approval = runtime.approvals.list()[0];
    assert.deepEqual(approval.request.principal.chain, [{ kind: "project", id: projectDir }, { kind: "runtime", id: "parent-runtime" }, { kind: "plugin", id: "example-plugin", label: "example-plugin" }]);
    runtime.approvals.approve(approval.id);
    await pending;
  } finally { clearSecurityRuntime(projectDir); await flushSecurityAuditLogs(); await rm(projectDir, { recursive: true, force: true }); }
});

for (const kind of ["plugin", "app"] as const) {
  test(`${kind} cannot disguise process execution after permission is denied`, async () => {
    const projectDir = mkdtempSync(join(tmpdir(), "pinory-host-permission-"));
    try {
      install(projectDir, "permission-owner", kind);
      const source = { kind, id: "permission-owner" };
      const host = createExtensionHostApi({ cwd: projectDir, extensionId: source.id, extensionKind: kind });
      setSourcePermission(projectDir, source, "agent-use", "allow");
      setSourcePermission(projectDir, source, "execution", "deny");
      for (const method of ["runCommand", "startCommand"] as const) {
        await assert.rejects(host.security[method]({ executable: process.execPath, arguments: ["-e", "throw Error('must not execute')"],
          capability: "file-read", resourceKind: "path", resource: join(projectDir, ".pi/data", `${kind}.permission-owner`, "allowed.json") }), /禁止/);
      }
      assert.equal(getSecurityRuntime(projectDir).approvals.list().length, 0);
    } finally { clearSecurityRuntime(projectDir); await flushSecurityAuditLogs(); await rm(projectDir, { recursive: true, force: true }); }
  });

  test(`${kind} commands always require execution permission even when labeled as Agent work`, async () => {
    const projectDir = mkdtempSync(join(tmpdir(), "pinory-managed-task-"));
    try {
      install(projectDir, "task-extension", kind); writeProjectRuntimeSettings(projectDir, { executionMode: "host-unrestricted" });
      const host = createExtensionHostApi({ extensionId: "task-extension", cwd: projectDir, extensionKind: kind });
      const runtime = getSecurityRuntime(projectDir);
      const command = (id: string) => host.security.runCommand({
        executable: process.execPath, arguments: ["-e", "process.stdout.write(process.argv[1])", id],
        capability: "agent-invoke", operation: "task.run", resourceKind: "task", resource: id,
        taskId: id, sessionId: `session-${id}`, background: true, timeoutMs: 5000
      });
      await assert.rejects(command("first"), /PERMISSION_REQUIRED/);
      assert.equal(runtime.approvals.list().length,0);
      const approval = runtime.approvals.deferred()[0];
      assert.ok(approval);
      assert.equal(approval.request.capability, "process.exec");
      assert.equal(approval.request.resource?.kind, "command");
      assert.match(JSON.stringify(approval.request.resource), /first/);
      runtime.approvals.approve(approval.id, "project");
      const firstResult = await command("first");
      assert.equal(firstResult.code, 0); assert.equal(firstResult.stdout, "first");
      const secondResult = await command("second");
      assert.equal(secondResult.code, 0); assert.equal(secondResult.stdout, "second");
      assert.equal(runtime.approvals.list().length, 0);
    } finally { clearSecurityRuntime(projectDir); await flushSecurityAuditLogs(); await rm(projectDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
  });

  test(`${kind} MCP connection and later tool calls keep the extension principal`, async () => {
    const projectDir = mkdtempSync(join(tmpdir(), "pinory-mcp-principal-"));
    let connection: Awaited<ReturnType<ReturnType<typeof createExtensionHostApi>["security"]["connectMcp"]>> | undefined;
    try {
      install(projectDir, "mcp-owner", kind);
      writeProjectRuntimeSettings(projectDir, { executionMode: "host-unrestricted", approvalMode: "manual" });
      const host = createExtensionHostApi({ extensionId: "mcp-owner", cwd: projectDir, extensionKind: kind });
      const config = { transport: "streamable-http" as const, url: "http://127.0.0.1:1/mcp", ...(kind === "app" ? { protocolVersion: "2026-07-28" as const } : {}) };
      await assert.rejects(host.security.connectMcp(config, { projectDir: tmpdir() }), /bound to its project/);
      const runtime = getSecurityRuntime(projectDir);
      const pending = withSecurityContext({ projectDir, chain: [{ kind: "runtime", id: "parent" }] }, () => host.security.connectMcp(config));
      const approval = runtime.approvals.list()[0];
      assert.deepEqual(approval.request.principal.chain, [{ kind: "project", id: projectDir }, { kind: "runtime", id: "parent" }, { kind, id: "mcp-owner", label: "mcp-owner" }]);
      runtime.approvals.approve(approval.id);
      connection = await pending;
      const call = connection.callTool({ name: "inspect" });
      const callRejected = assert.rejects(call);
      const invoke = await waitForApproval(runtime, "tools/call:inspect");
      assert.ok(invoke);
      assert.deepEqual(invoke.request.principal.chain, [{ kind: "project", id: projectDir }, { kind: "runtime", id: "parent" }, { kind, id: "mcp-owner", label: "mcp-owner" }]);
      assert.equal(invoke.request.principal.chain.at(-1)?.kind, kind);
      assert.equal(invoke.request.principal.chain.at(-1)?.id, "mcp-owner");
      runtime.approvals.deny(invoke.id);
      await callRejected;
      writeFileSync(join(projectDir, ".pi", "settings.json"), JSON.stringify({ [kind === "app" ? "apps" : "plugins"]: { entries: { "mcp-owner": { enabled: false } } } }));
      await assert.rejects(connection.callTool({ name: "inspect" }), /stopped or replaced/);
    } finally { await connection?.close(); clearSecurityRuntime(projectDir); await flushSecurityAuditLogs(); await rm(projectDir, { recursive: true, force: true }); }
  });

  test(`${kind} host API cannot claim the supervisor service-start exemption`, async () => {
    const projectDir = mkdtempSync(join(tmpdir(), "pinory-plugin-start-"));
    try {
      install(projectDir, "example-extension", kind);
      writeProjectRuntimeSettings(projectDir, { executionMode: "host-unrestricted", approvalMode: "smart" });
      const host = createExtensionHostApi({ extensionId: "example-extension", cwd: projectDir, extensionKind: kind });
      const runtime = getSecurityRuntime(projectDir);
      const start=()=>host.security.enforceExecution({ capability: kind === "app" ? "app-run" : "plugin-run", source: kind, operation: "service.start",
        resourceKind: kind, resource: "example-extension:worker", background: true, enabledPluginServiceStart: true });
      await assert.rejects(start(), /PERMISSION_REQUIRED/);
      assert.equal(runtime.approvals.list().length,0);
      const approval = runtime.approvals.deferred()[0];
      assert.ok(approval);
      assert.equal(approval.request.capability, `${kind}.load`);
      assert.equal(approval.request.principal.chain.at(-1)?.kind, kind);
      assert.match(approval.decisionReason, /后台任务/);
      runtime.approvals.approve(approval.id,"project");
      await start();
    } finally { clearSecurityRuntime(projectDir); await flushSecurityAuditLogs(); await rm(projectDir, { recursive: true, force: true }); }
  });
}
