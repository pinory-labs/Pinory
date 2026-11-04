import { flushSecurityAuditLogs } from "../../security/audit.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import directoryGuard from "./index.ts";
import { writeProjectRuntimeSettings } from "../../project-settings.ts";
import { clearSecurityRuntime, getSecurityRuntime } from "../../security/runtime.ts";

test("manual file approval works even when project directory restriction is disabled", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-file-approval-"));
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  try {
    writeProjectRuntimeSettings(root, { approvalMode: "manual", executionMode: "host-unrestricted" });
    directoryGuard({ on(type: string, handler: (event: unknown, ctx: unknown) => unknown) { handlers.set(type, handler); } } as unknown as ExtensionAPI);
    const ctx = { cwd: root, sessionManager: { getSessionId: () => "file-approval-session" } };
    const runtime = getSecurityRuntime(root);
    const outsidePath = join(root, "..", "pinory-outside-example.txt");
    const pending = handlers.get("tool_call")!({ type: "tool_call", toolName: "write", toolCallId: "write-fixture",
      input: { path: outsidePath, content: "hello" } }, ctx);
    assert.equal(runtime.approvals.list().length, 1);
    runtime.approvals.approve(runtime.approvals.list()[0].id, "once");
    assert.equal(await pending, undefined);
    const denied = handlers.get("tool_call")!({ type: "tool_call", toolName: "edit", toolCallId: "edit-fixture",
      input: { path: outsidePath, oldText: "hello", newText: "bye" } }, ctx);
    assert.equal(runtime.approvals.list().length, 1);
    runtime.approvals.deny(runtime.approvals.list()[0].id);
    assert.equal((await denied as { block: boolean }).block, true);
    assert.equal(await handlers.get("tool_call")!({ type: "tool_call", toolName: "read", toolCallId: "read-fixture",
      input: { path: "example.txt" } }, ctx), undefined);
    assert.equal(runtime.approvals.list().length, 0);
  } finally {
    clearSecurityRuntime(root);
    await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true });
  }
});

test("native path expansion is checked against the actual file for all file tools", async t => {
  const home = mkdtempSync(join(tmpdir(), "pinory-native-paths-")), cwd = join(home, "project");
  t.after(async () => { clearSecurityRuntime(cwd); await flushSecurityAuditLogs(); rmSync(home, { recursive: true, force: true }); });
  writeProjectRuntimeSettings(cwd, { executionMode: "project-isolated" });
  const handlers = new Map<string, (event: unknown, ctx: unknown) => any>();
  directoryGuard({ on(type: string, handler: (event: unknown, ctx: unknown) => any) { handlers.set(type, handler); } } as unknown as ExtensionAPI);
  const ctx = { cwd, sessionManager: { getSessionId: () => "native-paths", getBranch: () => [] } };
  for (const toolName of ["read", "write", "edit", "grep", "find", "ls"])
    for (const path of ["@" + join(home, "outside.txt"), pathToFileURL(join(home, "outside.txt")).href, "~/pinory-outside-file.txt"]) {
      const result = await handlers.get("tool_call")!({ type: "tool_call", toolName, toolCallId: toolName, input: { path } }, ctx);
      assert.equal(result?.block, true, `${toolName}: ${path}`);
      assert.match(result.reason, /文件范围|项目/);
    }
});

test("mapped project paths resolve consistently for isolated file tools", async t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-mapped-project-paths-"));
  t.after(async () => { clearSecurityRuntime(root); await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true }); });
  writeProjectRuntimeSettings(root, { executionMode: "project-isolated", approvalMode: "trusted" });
  const handlers = new Map<string, (event: any, ctx: any) => any>();
  directoryGuard({ on(type: string, handler: (event: any, ctx: any) => any) { handlers.set(type, handler); } } as unknown as ExtensionAPI);
  const ctx = { cwd: root, sessionManager: { getSessionId: () => "mapped-project-paths", getBranch: () => [] } };
  const dataPath = join(root, ".pi", "data", "skill.fixture", "run.json");
  mkdirSync(join(root, ".pi", "data", "skill.fixture"), { recursive: true });
  writeFileSync(dataPath, "existing");

  for (const toolName of ["read", "grep", "find", "ls"] as const) {
    const event = { type: "tool_call", toolName, toolCallId: toolName, input: { path: "/workspace/.pi/data/skill.fixture/run.json" } };
    assert.equal(await handlers.get("tool_call")!(event, ctx), undefined, toolName);
    assert.equal(event.input.path, dataPath, `${toolName} receives the host path after authorization`);
  }

  for (const toolName of ["write", "edit"] as const) {
    const event = { type: "tool_call", toolName, toolCallId: toolName, input: { path: "/workspace/.pi/data/skill.fixture/run.json" } };
    assert.equal(await handlers.get("tool_call")!(event, ctx), undefined, toolName);
    assert.equal(event.input.path, dataPath, `${toolName} receives the host path after authorization`);
  }

  const outside = { type: "tool_call", toolName: "write", toolCallId: "outside", input: { path: "/workspace/../../outside.txt" } };
  assert.equal((await handlers.get("tool_call")!(outside, ctx)).block, true);

  for (const path of ["/tmp/host-collision.txt", "/pinory/data/global/host-collision.txt"]) {
    const event = { type: "tool_call", toolName: "read", toolCallId: path, input: { path } };
    const result = await handlers.get("tool_call")!(event, ctx);
    assert.equal(result.block, true);
    assert.match(result.reason, /不在隔离环境当前项目或已授权共享目录的挂载范围内/);
  }
});

test("host-unrestricted file tools keep native paths without imposing a project boundary", async t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-host-file-paths-"));
  t.after(async () => { clearSecurityRuntime(root); await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true }); });
  writeProjectRuntimeSettings(root, { executionMode: "host-unrestricted", approvalMode: "trusted" });
  const handlers = new Map<string, (event: any, ctx: any) => any>();
  directoryGuard({ on(type: string, handler: (event: any, ctx: any) => any) { handlers.set(type, handler); } } as unknown as ExtensionAPI);
  const ctx = { cwd: root, sessionManager: { getSessionId: () => "host-file-paths", getBranch: () => [] } };
  for (const toolName of ["read", "write", "edit", "grep", "find", "ls"])
    for (const path of [join(root, "..", "outside.txt"), "/workspace/example.txt"]) {
      const event = { type: "tool_call", toolName, toolCallId: toolName, input: { path } };
      assert.equal(await handlers.get("tool_call")!(event, ctx), undefined, `${toolName}: ${path}`);
      assert.equal(event.input.path, path);
  }
});

test("isolated shell commands keep container paths in the execution namespace", async t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-shell-container-paths-"));
  t.after(async () => { clearSecurityRuntime(root); await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true }); });
  writeProjectRuntimeSettings(root, { executionMode: "project-isolated", approvalMode: "trusted" });
  const handlers = new Map<string, (event: any, ctx: any) => any>();
  directoryGuard({ on(type: string, handler: (event: any, ctx: any) => any) { handlers.set(type, handler); } } as unknown as ExtensionAPI);
  const ctx = { cwd: root, sessionManager: { getSessionId: () => "shell-container-paths", getBranch: () => [] } };
  for (const toolName of ["bash"])
    for (const command of [
      "node run.mjs finish-order --run-path /workspace/.pi/data/skill.fixture/run.json",
      "node run.mjs --cache /tmp/fixture.json",
      "node run.mjs --input ../../container-relative/path.json"
    ]) {
      const event = { type: "tool_call", toolName, toolCallId: toolName, input: { command } };
      assert.equal(await handlers.get("tool_call")!(event, ctx), undefined, `${toolName}: ${command}`);
      assert.equal(event.input.command, command);
    }
});
