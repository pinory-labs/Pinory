import assert from "node:assert/strict";
import test from "node:test";
import { evaluateExecutionRequest } from "../execution-policy.ts";
import { markManagedRuntimeCatalogInstallation, markManagedRuntimeInstallation } from "./managed-resources.ts";
import { runtimeDir } from "../paths.ts";
import { createDefaultSecurityPolicy, evaluateCapabilityRequest } from "./policy.ts";
import type { CapabilityRequest } from "./types.ts";

test("only the host-marked runtime installation may cross project roots", () => {
  const projectDir = "/tmp/pinory-managed-runtime-project";
  const request = {
    projectDir,
    source: "system" as const,
    capability: "file-write" as const,
    operation: "runtime.install",
    resourceKind: "path" as const,
    resource: `${runtimeDir}/python/3.12.15/linux-x64`,
  };
  const settings = { executionMode: "project-isolated" as const, disabledCapabilityTools: [], codemodeEnabled: false,
    approvalMode: "trusted" as const, approvalTimeoutMs: 30_000 };
  assert.equal(evaluateExecutionRequest(request, settings).effect, "deny");
  assert.equal(evaluateExecutionRequest(markManagedRuntimeInstallation(request), settings).effect, "allow");
  assert.equal(evaluateExecutionRequest(markManagedRuntimeInstallation({ ...request, resource: "/tmp/outside-runtime" }), settings).effect, "deny");
});

test("host installation provenance survives capability conversion but never widens caller roots", () => {
  const projectDir = "/tmp/pinory-managed-runtime-project";
  const request: CapabilityRequest = {
    source: "system", capability: "fs.write", operation: "runtime.install",
    resource: { kind: "path", path: runtimeDir + "/python/3.12.15/linux-x64", access: "write" },
    principal: { requestId: "managed-runtime-test", projectPath: projectDir, createdAt: new Date().toISOString(),
      root: { kind: "project", id: projectDir }, chain: [{ kind: "project", id: projectDir }] }
  };
  const policy = { ...createDefaultSecurityPolicy([projectDir]), approvalMode: "trusted" as const };
  const evaluate = (value: CapabilityRequest) => evaluateCapabilityRequest(value, { policy }).effect;
  assert.equal(evaluate(request), "deny");
  const marked = markManagedRuntimeInstallation(request);
  assert.equal(evaluate(marked), "allow", "host installation is independent of the project execution mount");
  assert.equal(evaluate({ ...marked, constraints: { roots: [projectDir] } }), "deny");
  const catalogMarked = markManagedRuntimeCatalogInstallation(request);
  assert.equal(evaluate({ ...catalogMarked, constraints: { roots: [projectDir] } }), "allow",
    "the catalog installer is the only runtime writer allowed to cross an isolated project's read-only mount");
  assert.equal(evaluate({ ...marked, constraints: { readOnly: true } }), "deny");
  assert.equal(evaluate({ ...marked, resource: { kind: "path", path: "/tmp/outside-runtime" } }), "deny");
  assert.equal(evaluate({ ...marked, source: "plugin" }), "deny");
  assert.equal(evaluate({ ...marked, capability: "fs.read" }), "deny");
  assert.equal(evaluate(JSON.parse(JSON.stringify(marked))), "deny", "RPC JSON cannot manufacture host provenance");
});
