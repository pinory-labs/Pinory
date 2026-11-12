import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { extensionDataPath } from "../../resources/extension-runtime/extension-data.ts";

test("three isolated projects share the browser binary without sharing Profiles, and a replacement Worker recovers proven-dead ownership", {
  skip: !process.env.PINORY_TEST_SUPERVISOR_IMAGE, timeout: 180000
}, async () => {
  const root = mkdtempSync(join(tmpdir(), "browser-project-ownership-"));
  const projects = [0, 1, 2].map(i => join(root, `project-${i}`));
  const previousImage = process.env.PINORY_CONTAINER_IMAGE;
  process.env.PINORY_CONTAINER_IMAGE = process.env.PINORY_TEST_SUPERVISOR_IMAGE;
  const { browserCall, stopBrowserServices } = await import("../../app/builtin-apps/browser/service.ts");
  const { writeProjectRuntimeSettings } = await import("../../app/core/project-settings.ts");
  const { projectContainers } = await import("../../app/core/security/sandbox/project-containers.ts");
  const { resolveContainerEngine } = await import("../../app/core/security/sandbox/container-engine.ts");
  const { runContainerCommand } = await import("../../app/core/security/sandbox/container-command.ts");
  const { flushSecurityAuditLogs } = await import("../../app/core/security/audit.ts");
  const call = async (project, name, args = {}) => {
    const result = await browserCall(project, name, args);
    assert.equal(result.isError, false, JSON.stringify(result)); return result.structuredContent;
  };
  const files = project => {
    const data = extensionDataPath(project, "pinory-browser", "app");
    return { lock: join(data, "locks/profiles/default.lock"), registry: join(data, "runtimes.json") };
  };
  try {
    for (const project of projects) {
      writeProjectRuntimeSettings(project, { executionMode: "project-isolated", approvalMode: "off" });
      await call(project, "account_save", { accountId: "default", mode: "fingerprint", gpuMode: "real", interactionMode: "direct", confirm: true });
    }
    const started = performance.now();
    const launched = await Promise.all(projects.map(project => call(project, "browser_launch", { session: "same-name", accountId: "default", headed: false, url: "about:blank", confirm: true })));
    const namespaces = projects.map(project => JSON.parse(readFileSync(join(files(project).lock, "owner.json"), "utf8")).ownerNamespace);
    assert.equal(new Set(namespaces).size, 3);
    assert.ok(namespaces.every(name => /^[a-f0-9]{12}-[a-f0-9-]{36}$/.test(name)));
    assert.ok(launched.every(runtime => runtime.accountId === "default"));
    const containers = projects.map(project => projectContainers.status().find(entry => entry.project === project).name);
    assert.equal(new Set(containers).size, 3);
    const stats = await runContainerCommand(resolveContainerEngine(), ["stats", "--no-stream", "--format", "{{json .}}", ...containers], 20000);
    assert.equal(stats.code, 0, stats.stderr);
    console.log(JSON.stringify({ concurrentProjects: 3, launchMs: Math.round(performance.now() - started), stats: stats.stdout?.trim().split(/\r?\n/).map(text => { const value = JSON.parse(text); return { name: value.Name, cpu: value.CPUPerc, memory: value.MemUsage, pids: value.PIDs }; }) }));

    const first = projects[0], { lock, registry } = files(first);
    const oldLock = readFileSync(join(lock, "owner.json"), "utf8"), oldRegistry = readFileSync(registry, "utf8");
    await stopBrowserServices(first);
    // Reproduce an interrupted execution's persisted metadata in this fixture
    // only. A live PID 2 in the replacement Worker must not validate it.
    mkdirSync(lock, { recursive: true }); writeFileSync(join(lock, "owner.json"), oldLock); writeFileSync(registry, oldRegistry);
    const restarted = await call(first, "browser_launch", { session: "replacement", accountId: "default", headed: false, url: "about:blank", confirm: true });
    const newLock = JSON.parse(readFileSync(join(lock, "owner.json"), "utf8"));
    assert.notEqual(newLock.ownerNamespace, namespaces[0]);
    assert.equal(newLock.ownerHostname, JSON.parse(oldLock).ownerHostname, "same project container is reused");
    assert.equal(newLock.ownerPid, JSON.parse(oldLock).ownerPid, "the fixture reproduces namespace PID reuse");
    const persisted = Object.values(JSON.parse(readFileSync(registry, "utf8")).runtimes);
    assert.equal(persisted.length, 1); assert.equal(persisted[0].session, newLock.session);
    assert.equal(restarted.accountId, "default");
    const stillAlive = await call(projects[1], "browser_state", { session: "same-name", maxElements: 1 });
    assert.ok(stillAlive);
    console.log(JSON.stringify({ sameContainer: true, reusedPid: newLock.ownerPid, deadExecutionRecovered: true, staleRuntimePruned: true, otherProjectUnaffected: true }));
  } finally {
    for (const project of projects) { await stopBrowserServices(project); await projectContainers.removeProject(project); }
    await flushSecurityAuditLogs();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    if (previousImage === undefined) delete process.env.PINORY_CONTAINER_IMAGE; else process.env.PINORY_CONTAINER_IMAGE = previousImage;
  }
});
