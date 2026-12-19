import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveRuntimeInstallation, resolveRuntimeLayout } from "../../resources/extension-runtime/runtime-environment.mjs";
import { createBotRuntimeProbe, runBotRuntimeProbe } from "../fixtures/bot-runtime.mjs";

test("an isolated project prepares missing Python privately and reuses it without writing shared runtime", {
  timeout: 300000,
  skip: !process.env.PINORY_TEST_SUPERVISOR_IMAGE
    ? "Set PINORY_TEST_SUPERVISOR_IMAGE to verify isolated cold runtime installation" : false
}, async () => {
  const installation = resolveRuntimeLayout(join(import.meta.dirname, "../.."));
  const node = resolveRuntimeInstallation(installation.runtime, "node", "linux", process.arch);
  assert.ok(node, "the production container needs a prepared Linux Node bootstrap");
  const root = mkdtempSync(join(tmpdir(), "pinory-runtime-cold-"));
  const runtime = join(root, "runtime"), project = join(root, "project");
  const nodeTarget = join(runtime, "node", node.version, `linux-${process.arch}`);
  mkdirSync(join(nodeTarget, "bin"), { recursive: true });
  copyFileSync(node.executable, join(nodeTarget, "bin", "node"));
  copyFileSync(join(node.directory, ".pinory-runtime.json"), join(nodeTarget, ".pinory-runtime.json"));
  mkdirSync(project);
  const python = { language: "python", version: "~3.12", dependencies: { lockFiles: { default: "requirements.lock" } } };
  const id = "cold-runtime-fixture";
  const packageRoot = createBotRuntimeProbe(project, id, {
    executable: "python", environment: python,
    arguments: ["-c", [
      "from pathlib import Path",
      "import json, sys",
      "platform = Path(sys.prefix).parents[1]",
      "print(json.dumps(dict(executable=sys.executable, base=sys.base_prefix, cache=(platform / '.cache').exists(), private=(platform.parents[1] / 'author.txt').exists())))",
    ].join("\n")],
  });
  writeFileSync(join(packageRoot, "requirements.lock"), "# no third-party packages in this fixture\n");
  const previousRuntime = process.env.PINORY_RUNTIME_DIR, previousImage = process.env.PINORY_CONTAINER_IMAGE;
  process.env.PINORY_RUNTIME_DIR = runtime;
  process.env.PINORY_CONTAINER_IMAGE = process.env.PINORY_TEST_SUPERVISOR_IMAGE;
  // Core is imported only after selecting the disposable runtime; the active
  // installation and its interpreter directories are never modified.
  const { authorizeExecutionAsync } = await import("../../app/core/execution-policy.ts");
  const { prepareExtensionCommand, extensionExecutionRequest } = await import("../../app/core/extension-environment.ts");
  const { writeProjectRuntimeSettings } = await import("../../app/core/project-settings.ts");
  const { ExecutionRunner } = await import("../../app/core/security/runner.ts");
  const { getSecurityRuntime } = await import("../../app/core/security/runtime.ts");
  const { projectContainers } = await import("../../app/core/security/sandbox/project-containers.ts");
  const { botContainerRoot } = await import("../../app/core/security/sandbox/task-workspace.ts");
  const { extensionDataPath } = await import("../../resources/extension-runtime/extension-data.ts");
  const { flushSecurityAuditLogs } = await import("../../app/core/security/audit.ts");
  try {
    writeProjectRuntimeSettings(project, { executionMode: "project-isolated", approvalMode: "trusted" });
    assert.equal(existsSync(join(runtime, "python")), false);
    const authorization = await authorizeExecutionAsync({ projectDir: project, source: "pi", capability: "command-execute",
      operation: "bash", command: "node <interpreter-check>", constraints: { cwd: project, roots: [project], timeoutMs: 240000 } });
    const attempts = [];
    const options = { projectDir: project, extensionId: id, extensionKind: "plugin", packageRoot,
      command: "node", args: ["-e", "const cp=require('node:child_process'),fs=require('node:fs');const r=cp.spawnSync(process.env.PINORY_PYTHON,['--version'],{encoding:'utf8'}),b=cp.spawnSync(process.env.PINORY_PYTHON,['-c','import sys;print(sys.base_prefix)'],{encoding:'utf8'});let writeCode;try{fs.writeFileSync(process.env.PINORY_PYTHON,'must-not-write')}catch(e){writeCode=e.code}process.stdout.write(JSON.stringify({version:r.stdout,basePrefix:b.stdout.trim(),python:process.env.PINORY_PYTHON,writeCode}));process.stderr.write(r.stderr);process.exit(r.status??1)"],
      environment: { language: "node", subprocesses: { python } }, authorization,
      onPreparationTiming: stage => { if (stage.startsWith("runner-attempt-")) attempts.push(stage); } };
    const denied = await authorizeExecutionAsync({ projectDir: project, source: "pi", capability: "command-execute",
      operation: "bash", command: "node <network-denied-check>", constraints: { cwd: project, roots: [project], network: "deny" } });
    await assert.rejects(prepareExtensionCommand({ ...options, authorization: denied }), /禁止直接联网下载/);
    assert.deepEqual(attempts, ["runner-attempt-1"], "do not start an unauthorized installer Worker");
    assert.equal(existsSync(join(runtime, "python")), false, "a missing-component check must not write shared runtime");
    attempts.length = 0;
    const coldStart = performance.now();
    const plan = await prepareExtensionCommand(options);
    const coldMs = performance.now() - coldStart;
    assert.deepEqual(attempts, ["runner-attempt-1", "runner-attempt-2"]);
    assert.equal(plan.authorization.request.capability, "process.exec");
    assert.deepEqual(plan.authorization.result.snapshot.effectiveConstraints.roots, [project]);
    assert.equal(plan.authorization.result.snapshot.effectiveConstraints.network, authorization.result.snapshot.effectiveConstraints.network);
    assert.equal(plan.writableMounts.some(mount => mount.source.startsWith(runtime)), false);
    const runner = new ExecutionRunner(getSecurityRuntime(project).broker);
    const result = await runner.run(extensionExecutionRequest(plan));
    assert.equal(result.code, 0, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.match(output.version, /^Python 3\.12\./);
    const dependencies = plan.env.PINORY_PYTHON.slice(0, -'/python/venv/bin/python'.length);
    assert.match(dependencies, /\/linux-[^/]+$/);
    assert.equal(output.python, `${dependencies}/python/venv/bin/python`);
    assert.ok(output.basePrefix.startsWith(`${dependencies}/`), 'the interpreter belongs to the same project and platform as the venv');
    assert.match(output.basePrefix.slice(dependencies.length), /^\/python@3\.12\.[0-9]+$/);
    assert.ok(["EACCES", "EROFS"].includes(output.writeCode), "business execution cannot rewrite a prepared interpreter");
    assert.equal(existsSync(join(runtime, "python")), false, "the shared runtime remains untouched after a real download");
    attempts.length = 0;
    const warmStart = performance.now();
    const warm = await prepareExtensionCommand(options);
    const warmMs = performance.now() - warmStart;
    assert.deepEqual(attempts, ["runner-attempt-1"], "the installed interpreter is reused without another installation");
    assert.equal(warm.executable, plan.executable);
    assert.equal(warm.env.PINORY_PYTHON, plan.env.PINORY_PYTHON);
    console.log(JSON.stringify({ test: "private-python-cold-warm", coldMs: Math.round(coldMs), warmMs: Math.round(warmMs) }));
    writeFileSync(join(extensionDataPath(project, id, "plugin"), "author.txt"), "private");
    await runBotRuntimeProbe(project, id, result => assert.deepEqual(JSON.parse(result), {
      executable: output.python, base: output.basePrefix, cache: false, private: false,
    }));
  } finally {
    await projectContainers.removeProject(botContainerRoot(project));
    await projectContainers.removeProject(project);
    await flushSecurityAuditLogs();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    if (previousRuntime === undefined) delete process.env.PINORY_RUNTIME_DIR; else process.env.PINORY_RUNTIME_DIR = previousRuntime;
    if (previousImage === undefined) delete process.env.PINORY_CONTAINER_IMAGE; else process.env.PINORY_CONTAINER_IMAGE = previousImage;
  }
});
