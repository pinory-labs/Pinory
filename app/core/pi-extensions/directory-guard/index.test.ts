import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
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
    writeProjectRuntimeSettings(root, { approvalMode: "manual", directoryRestriction: "unrestricted" });
    directoryGuard({ on(type: string, handler: (event: unknown, ctx: unknown) => unknown) { handlers.set(type, handler); } } as unknown as ExtensionAPI);
    const ctx = { cwd: root, sessionManager: { getSessionId: () => "file-approval-session" } };
    const runtime = getSecurityRuntime(root);
    const pending = handlers.get("tool_call")!({ type: "tool_call", toolName: "write", toolCallId: "write-fixture",
      input: { path: "example.txt", content: "hello" } }, ctx);
    assert.equal(runtime.approvals.list().length, 1);
    runtime.approvals.approve(runtime.approvals.list()[0].id, "once");
    assert.equal(await pending, undefined);
    const denied = handlers.get("tool_call")!({ type: "tool_call", toolName: "edit", toolCallId: "edit-fixture",
      input: { path: "example.txt", oldText: "hello", newText: "bye" } }, ctx);
    assert.equal(runtime.approvals.list().length, 1);
    runtime.approvals.deny(runtime.approvals.list()[0].id);
    assert.equal((await denied as { block: boolean }).block, true);
    assert.equal(await handlers.get("tool_call")!({ type: "tool_call", toolName: "read", toolCallId: "read-fixture",
      input: { path: "example.txt" } }, ctx), undefined);
    assert.equal(runtime.approvals.list().length, 0);
  } finally {
    clearSecurityRuntime(root);
    rmSync(root, { recursive: true, force: true });
  }
});

test("native path expansion is checked against the actual file for all file tools", async t => {
  const home = mkdtempSync(join(tmpdir(), "pinory-native-paths-")), cwd = join(home, "project");
  t.after(() => { clearSecurityRuntime(cwd); rmSync(home, { recursive: true, force: true }); });
  writeProjectRuntimeSettings(cwd, { directoryRestriction: "project" });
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
