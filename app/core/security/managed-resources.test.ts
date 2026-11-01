import assert from "node:assert/strict";
import test from "node:test";
import { evaluateExecutionRequest } from "../execution-policy.ts";
import { markManagedRuntimeInstallation } from "./managed-resources.ts";
import { runtimeDir } from "../paths.ts";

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
