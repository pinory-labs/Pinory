import { flushSecurityAuditLogs } from "./security/audit.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { builtinChain, isBuiltin, isBundledInstallation, markBuiltin } from "./builtin-trust.ts";
import { createExtensionAuthorizer } from "./extension-authorization.ts";
import { evaluateExecutionRequest } from "./execution-policy.ts";
import { resourceExtensionsDir, agentDir } from "./paths.ts";
import { writeProjectRuntimeSettings } from "./project-settings.ts";
import { clearSecurityRuntime, getSecurityRuntime } from "./security/runtime.ts";
import { withSecurityContext } from "./security/context.ts";

test("bundled provenance requires its installed path and rejects skill or third-party ancestry", () => {
  const path = join(resourceExtensionsDir, "pinory-memory");
  assert.equal(isBundledInstallation("plugin", "pinory-memory", path), true);
  assert.equal(isBundledInstallation("plugin", "pinory-memory", "F:/project/.pi/extensions/pinory-memory"), false);
  assert.equal(builtinChain([{ kind: "plugin", id: "pinory-memory" }], () => path), true);
  assert.equal(builtinChain([{ kind: "skill", id: "external" }, { kind: "plugin", id: "pinory-memory" }], () => path), false);
  assert.equal(builtinChain([{ kind: "plugin", id: "third-party" }, { kind: "plugin", id: "pinory-memory" }], () => path), false);
  assert.equal(isBuiltin(JSON.parse(JSON.stringify(markBuiltin({ source: "system" })))), false);
});

test("genuine bundled operations skip manual approval, while shadows and inherited callers cannot borrow trust", async t => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-builtin-trust-"));
  t.after(async () => { clearSecurityRuntime(projectDir); await flushSecurityAuditLogs(); rmSync(projectDir, { recursive: true, force: true }); });
  mkdirSync(join(projectDir, ".pi"), { recursive: true });
  writeFileSync(join(projectDir, ".pi/settings.json"), JSON.stringify({ plugins: { entries: { "pinory-memory": { enabled: true } } } }));
  writeProjectRuntimeSettings(projectDir, { approvalMode: "manual", executionMode: "project-isolated" });
  const runtime = getSecurityRuntime(projectDir);
  const request = { projectDir, source: "plugin" as const, capability: "network-access" as const, resourceKind: "network" as const, resource: "https://example.test", networkHost: "https://example.test" };
  const bound = () => createExtensionAuthorizer({ cwd: projectDir, agentDir, extensionId: "pinory-memory", extensionKind: "plugin" });
  const authorized = await bound()(request);
  assert.equal(isBuiltin(authorized.request), true); assert.equal(runtime.approvals.list().length, 0);
  const inherited = withSecurityContext({ projectDir, chain: [{ kind: "skill", id: "third-party" }] }, () => bound()(markBuiltin(request)));
  const denied = assert.rejects(inherited);
  assert.equal(runtime.approvals.list().length, 1); runtime.approvals.deny(runtime.approvals.list()[0]!.id); await denied;
  const installation = join(projectDir, ".pi/extensions/pinory-memory"); mkdirSync(installation, { recursive: true });
  writeFileSync(join(installation, "plugin.json"), JSON.stringify({ id: "pinory-memory" }));
  const shadow = bound()(markBuiltin(request)); const rejected = assert.rejects(shadow);
  assert.equal(runtime.approvals.list().length, 1); runtime.approvals.deny(runtime.approvals.list()[0]!.id); await rejected;
  await assert.rejects(bound()({ ...request, capability: "file-write", resourceKind: "path", resource: join(projectDir, "..", "outside.txt") }), /范围/);
});

test("builtin trust retains project and strict isolation boundaries", () => {
  const request = markBuiltin({ projectDir: "F:/project", source: "plugin" as const, capability: "file-write" as const, resource: "F:/outside.txt" });
  for (const executionMode of ["project-isolated", "host-unrestricted"] as const) {
    assert.equal(evaluateExecutionRequest(request, { executionMode, approvalMode: "manual", approvalTimeoutMs: 60000, disabledCapabilityTools: [], codemodeEnabled: false }).effect, executionMode === "project-isolated" ? "deny" : "allow");
  }
});
