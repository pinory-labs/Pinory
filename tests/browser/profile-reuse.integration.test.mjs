import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

for (const executionMode of ["host-unrestricted", "project-isolated"]) test(`same Profile shares tabs, rejects explicit conflicts and restarts after final stop (${executionMode})`, {
  skip: process.env.PINORY_BROWSER_E2E !== "1" || executionMode === "project-isolated" && !process.env.PINORY_TEST_SUPERVISOR_IMAGE,
  timeout: 120000
}, async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-profile-reuse-"));
  const previousImage = process.env.PINORY_CONTAINER_IMAGE;
  if (process.env.PINORY_TEST_SUPERVISOR_IMAGE) process.env.PINORY_CONTAINER_IMAGE = process.env.PINORY_TEST_SUPERVISOR_IMAGE;
  const { browserCall, stopBrowserServices } = await import("../../app/builtin-apps/browser/service.ts");
  const { writeProjectRuntimeSettings } = await import("../../app/core/project-settings.ts");
  const { projectContainers } = await import("../../app/core/security/sandbox/project-containers.ts");
  const { flushSecurityAuditLogs } = await import("../../app/core/security/audit.ts");
  const call = async (name, args = {}) => {
    const result = await browserCall(root, name, args);
    assert.equal(result.isError, false, JSON.stringify(result)); return result.structuredContent;
  };
  const account = { accountId: "default", mode: "fingerprint", fingerprintSeed: 127041, gpuMode: "real", disableSpoofing: ["canvas"], viewport: { width: 1368, height: 872 }, confirm: true };
  const launch = { accountId: "default", url: "about:blank", confirm: true };
  const headed = executionMode === "project-isolated";
  try {
    writeProjectRuntimeSettings(root, { executionMode, approvalMode: "trusted" });
    await call("account_save", account);
    const [first, second] = await Promise.all([
      call("browser_launch", { ...launch, session: "first", headed }),
      call("browser_launch", { ...launch, session: "second" })
    ]);
    assert.equal(first.pid, second.pid); assert.notEqual(first.target.id, second.target.id);
    assert.deepEqual(second.viewport, account.viewport);
    const updated = await call("account_save", { ...account, fingerprintReference: { platform: "Windows", capturedAt: "2026-11-12T00:00:00.000Z" } });
    const repeated = await call("browser_launch", { ...launch, session: "first" });
    assert.equal(repeated.reused, true); assert.equal(repeated.pid, first.pid); assert.equal(repeated.target.id, first.target.id);
    assert.ok(updated.updatedAt);
    const conflict = await browserCall(root, "browser_launch", { ...launch, session: "conflict", headed: !headed, viewport: { width: 1920, height: 1080 } });
    assert.equal(conflict.isError, true);
    assert.equal(conflict.structuredContent.code, "BROWSER_PROFILE_CONFIGURATION_MISMATCH");
    assert.deepEqual(conflict.structuredContent.launchSettingsDifferences, [
      { field: "headed", running: headed, requested: !headed },
      { field: "viewport", running: account.viewport, requested: { width: 1920, height: 1080 } }
    ]);
    await call("browser_stop", { session: "first", confirm: true });
    const surviving = await call("browser_launch", { ...launch, session: "second" });
    assert.equal(surviving.pid, second.pid); assert.equal(surviving.target.id, second.target.id);
    await call("browser_stop", { session: "second", confirm: true });
    const restarted = await call("browser_launch", { ...launch, session: "restarted", headed: false, viewport: { width: 1920, height: 1080 } });
    assert.deepEqual(restarted.viewport, { width: 1920, height: 1080 });
    assert.notEqual(restarted.pid, first.pid);
    await call("browser_stop", { session: "restarted", confirm: true });
    console.log(JSON.stringify({ executionMode, sharedPid: first.pid, separateTabs: true, metadataReuse: true, exactConflict: true, otherSessionSurvived: true, reopenedAfterLastStop: true }));
  } finally {
    await stopBrowserServices(root);
    if (executionMode === "project-isolated") await projectContainers.removeProject(root);
    await flushSecurityAuditLogs();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    if (previousImage === undefined) delete process.env.PINORY_CONTAINER_IMAGE; else process.env.PINORY_CONTAINER_IMAGE = previousImage;
  }
});
