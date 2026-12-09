import { flushSecurityAuditLogs } from "./security/audit.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { builtinChain, isBuiltin, isBundledInstallation, markBuiltin } from "./builtin-trust.ts";
import { createExtensionAuthorizer } from "./extension-authorization.ts";
import { createDefaultSecurityPolicy, evaluateCapabilityRequest } from "./security/policy.ts";
import { createProjectPrincipal } from "./security/project-principal.ts";
import type { CapabilityRequest } from "./security/types.ts";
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

test("bundled SDK calls and a project installation request the same approval", async t => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-builtin-trust-"));
  t.after(async () => { clearSecurityRuntime(projectDir); await flushSecurityAuditLogs(); rmSync(projectDir, { recursive: true, force: true }); });
  mkdirSync(join(projectDir, ".pi"), { recursive: true });
  writeFileSync(join(projectDir, ".pi/settings.json"), JSON.stringify({ plugins: { entries: { "pinory-memory": { enabled: true } } } }));
  writeProjectRuntimeSettings(projectDir, { approvalMode: "manual", executionMode: "project-isolated" });
  const runtime = getSecurityRuntime(projectDir);
  const request = { projectDir, source: "plugin" as const, capability: "network-access" as const, resourceKind: "network" as const, resource: "https://example.test", networkHost: "https://example.test" };
  const bound = () => createExtensionAuthorizer({ cwd: projectDir, agentDir, extensionId: "pinory-memory", extensionKind: "plugin" });
  const bundled = assert.rejects(bound()(request));
  assert.equal(runtime.approvals.list().length, 1); runtime.approvals.deny(runtime.approvals.list()[0]!.id); await bundled;
  const inherited = withSecurityContext({ projectDir, chain: [{ kind: "skill", id: "third-party" }] }, () => bound()(markBuiltin(request)));
  const denied = assert.rejects(inherited);
  assert.equal(runtime.approvals.list().length, 1); runtime.approvals.deny(runtime.approvals.list()[0]!.id); await denied;
  const installation = join(projectDir, ".pi/extensions/pinory-memory"); mkdirSync(installation, { recursive: true });
  writeFileSync(join(installation, "plugin.json"), JSON.stringify({ id: "pinory-memory" }));
  const shadow = bound()(markBuiltin(request)); const rejected = assert.rejects(shadow);
  assert.equal(runtime.approvals.list().length, 1); runtime.approvals.deny(runtime.approvals.list()[0]!.id); await rejected;
  await assert.rejects(bound()({ ...request, capability: "file-write", resourceKind: "path", resource: join(projectDir, "..", "outside.txt") }), /范围/);
});

test("bundled permission applies only to a host-managed service start and preserves hard denial", () => {
  const policy = createDefaultSecurityPolicy();
  const request: CapabilityRequest = { principal: createProjectPrincipal("F:/project", { chain: [{ kind: "plugin", id: "pinory-memory" }] }),
    capability: "plugin.load", operation: "service.start", source: "system", approvalRequired: true,
    resource: { kind: "plugin", plugin: "pinory-memory" } };
  assert.equal(evaluateCapabilityRequest(markBuiltin(request), { policy }).effect, "allow");
  assert.equal(evaluateCapabilityRequest(request, { policy }).effect, "ask");
  assert.equal(evaluateCapabilityRequest(markBuiltin({ ...request, operation: "plugin.load" }), { policy }).effect, "ask");
  assert.equal(evaluateCapabilityRequest(markBuiltin(request), { policy: { ...policy, hardDeny: ["plugin.load"] } }).effect, "deny");
});
