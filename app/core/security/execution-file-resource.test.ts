import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { bindExecutionFile, copyExecutionFile } from "./execution-file-resource.ts";
import { withSecurityContext } from "./context.ts";
import { createSystemPrincipal, CapabilityBroker } from "./broker.ts";
import { createDefaultSecurityPolicy, evaluateCapabilityRequest } from "./policy.ts";
import { ExecutionRunner } from "./runner.ts";
import { beginProjectTransition } from "../project-execution-gate.ts";
import type { CapabilityRequest } from "./types.ts";

test("native execution resources cannot be forged, cross projects, survive transitions or elevate extension calls", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-native-file-"));
  try {
    const source = bindExecutionFile({ projectDir: root, resource: "/etc/os-release" });
    const request = copyExecutionFile(source, { capability: "fs.read", operation: "agent.read",
      principal: createSystemPrincipal({ projectPath: root }), resource: { kind: "execution-path", path: "/etc/os-release", access: "read" }
    } as CapabilityRequest);
    const evaluate = (value = request) => evaluateCapabilityRequest(value, { policy: createDefaultSecurityPolicy([root]) }).effect;
    assert.equal(evaluate(), "allow");
    assert.equal(evaluate(JSON.parse(JSON.stringify(request))), "deny");
    assert.equal(evaluate({ ...request, resource: { kind: "execution-path", path: "/etc/shadow", access: "read" } }), "deny");
    assert.equal(evaluate({ ...request, principal: { ...request.principal, projectPath: root + "-other" } }), "deny");
    assert.equal(withSecurityContext({ projectDir: root, chain: [{ kind: "app", id: "files" }] }, () => evaluate()), "deny");
    assert.equal(withSecurityContext({ projectDir: root, constraints: { roots: [join(root, "single.txt")] } }, () => evaluate()), "deny");
    for (const path of ["/", "/proc/self/environ", "/pinory/userdata", "/workspace/.pi/pinory", "/etc/../pinory/worker"])
      assert.throws(() => bindExecutionFile({ projectDir: root, resource: path }));
    const transition = beginProjectTransition(root);
    await transition.ready;
    transition.release();
    assert.equal(evaluate(), "deny");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("a single-file read grant cannot start an arbitrary executable through the command runner", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-file-grant-"));
  try {
    const path = join(root, "SKILL.md"); writeFileSync(path, "instructions");
    const broker = new CapabilityBroker({ policy: createDefaultSecurityPolicy([root]) });
    const request: CapabilityRequest = { capability: "fs.read", operation: "agent.read",
      principal: createSystemPrincipal({ projectPath: root }), resource: { kind: "path", path }, constraints: { roots: [path], readOnly: true } };
    const authorization = { request, result: broker.assert(request) };
    await assert.rejects(new ExecutionRunner(broker).start({ executable: process.execPath, arguments: ["-e", "process.exit(0)"],
      cwd: root, authorization }), /File authorization cannot launch arbitrary programs/);
    assert.deepEqual(authorization.result.snapshot.effectiveConstraints.roots, [path]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
