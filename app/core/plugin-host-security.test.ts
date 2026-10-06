import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createPluginHostApi } from "./plugin-host-api.ts";
import { writeProjectRuntimeSettings } from "./project-settings.ts";
import { clearSecurityRuntime, getSecurityRuntime } from "./security/runtime.ts";
import { withSecurityContext } from "./security/context.ts";

test("plugin host approvals keep plugin identity and the inherited caller chain", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-plugin-identity-"));
  try {
    writeProjectRuntimeSettings(projectDir, { approvalMode: "manual" });
    const host = createPluginHostApi({ pluginId: "example-plugin", cwd: projectDir });
    const runtime = getSecurityRuntime(projectDir);
    const pending = withSecurityContext({ projectDir, chain: [{ kind: "runtime", id: "parent-runtime" }] },
      () => host.security.enforceExecution({ capability: "command-execute", source: "plugin", command: "node --version" }));
    const approval = runtime.approvals.list()[0];
    assert.deepEqual(approval.request.principal.chain, [{ kind: "runtime", id: "parent-runtime" }, { kind: "plugin", id: "example-plugin" }]);
    runtime.approvals.approve(approval.id);
    await pending;
  } finally { clearSecurityRuntime(projectDir); await rm(projectDir, { recursive: true, force: true }); }
});

test("plugin host API cannot claim the supervisor service-start exemption", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-plugin-start-"));
  try {
    writeProjectRuntimeSettings(projectDir, { approvalMode: "smart" });
    const host = createPluginHostApi({ pluginId: "example-plugin", cwd: projectDir });
    const runtime = getSecurityRuntime(projectDir);
    const pending = host.security.enforceExecution({ capability: "plugin-run", source: "plugin", operation: "service.start",
      resourceKind: "plugin", resource: "example-plugin:worker", background: true, enabledPluginServiceStart: true });
    const approval = runtime.approvals.list()[0];
    assert.ok(approval);
    assert.match(approval.decisionReason, /后台任务/);
    runtime.approvals.approve(approval.id);
    await pending;
  } finally { clearSecurityRuntime(projectDir); await rm(projectDir, { recursive: true, force: true }); }
});
