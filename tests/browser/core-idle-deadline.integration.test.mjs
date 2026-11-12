import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";

// Deliberately use the production five-minute clock and the real Core service,
// including Supervisor in isolated mode. No clock override or direct Manager.
test("production browser deadline releases its Profile and Worker", {
  skip: process.env.PINORY_BROWSER_IDLE_E2E !== "1", concurrency: 2, timeout: 420000
}, async t => {
  const { browserCall, browserPanelCall, stopBrowserServices } = await import("../../app/builtin-apps/browser/service.ts");
  const { writeProjectRuntimeSettings } = await import("../../app/core/project-settings.ts");
  const { projectContainers } = await import("../../app/core/security/sandbox/project-containers.ts");
  const { flushSecurityAuditLogs } = await import("../../app/core/security/audit.ts");
  await Promise.all(["host-unrestricted", "project-isolated"].map(executionMode => t.test(executionMode, {
    skip: executionMode === "project-isolated" && !process.env.PINORY_TEST_SUPERVISOR_IMAGE,
    timeout: 410000
  }, async () => {
    const project = mkdtempSync(join(tmpdir(), "pinory-core-idle-"));
    const viewer = `idle-${executionMode}`;
    const call = async (name, args = {}) => {
      const result = await browserCall(project, name, args);
      assert.equal(result.isError, false, JSON.stringify(result)); return result.structuredContent;
    };
    const launch = { session: "fixture", accountId: "default", url: "about:blank", confirm: true };
    const headed = executionMode === "project-isolated";
    try {
      writeProjectRuntimeSettings(project, { executionMode, approvalMode: "trusted" });
      await call("account_save", { accountId: "default", mode: "fingerprint", fingerprintSeed: 127041,
        gpuMode: "real", disableSpoofing: ["canvas"], viewport: { width: 1368, height: 872 }, confirm: true });
      const accountFile = join(project, ".pi", "data", "app.pinory-browser", "accounts.json");
      const accountHash = () => createHash("sha256").update(readFileSync(accountFile)).digest("hex");
      const savedAccount = accountHash();
      const first = await call("browser_launch", { ...launch, headed });
      const worker = [...globalThis.__pinoryBrowserWorkers.values()].find(value => value.projectDir === project);
      const managed = worker.managed;
      assert.ok(managed);
      await browserPanelCall(project, viewer, "bootstrap");
      let activity = (await call("browser_environment")).activeSessions[0].activity;
      assert.equal(activity.idleTimeoutMs, 300000);
      assert.equal(activity.activeOperations, 0);
      const lastActivity = activity.lastActivityAt;
      const started = Date.parse(lastActivity);
      let passiveReads = 0, lastProgress = 0;
      while (Date.now() - started < 285000) {
        await pause(4000);
        const panel = await browserPanelCall(project, viewer, "refresh");
        assert.ok(panel.view);
        activity = (await call("browser_environment")).activeSessions[0].activity;
        assert.equal(activity.lastActivityAt, lastActivity, "passive UI and environment reads cannot renew idle time");
        assert.equal(activity.activeOperations, 0);
        passiveReads++;
        const elapsed = Date.now() - started;
        if (elapsed - lastProgress >= 60000) {
          console.log(JSON.stringify({ executionMode, elapsedMs: elapsed, passiveReads, activity }));
          lastProgress = elapsed;
        }
      }
      const deadline = started + 320000;
      while (worker.managed === managed && Date.now() < deadline) await pause(100);
      const releasedAfterMs = Date.now() - started;
      assert.equal(worker.managed, undefined, "idle browser must release its Worker without a second five-minute wait");
      assert.ok(releasedAfterMs >= 299000 && releasedAfterMs < 320000, String(releasedAfterMs));
      const registryFile = join(project, ".pi", "data", "app.pinory-browser", "runtimes.json");
      assert.equal(Object.keys(JSON.parse(readFileSync(registryFile, "utf8")).runtimes).length, 0);
      assert.equal(accountHash(), savedAccount);
      const second = await call("browser_launch", { ...launch, headed: !headed, viewport: { width: 1920, height: 1080 } });
      assert.equal(second.reused, undefined);
      assert.deepEqual(second.viewport, { width: 1920, height: 1080 });
      // PIDs can repeat inside fresh Linux namespaces; Worker identity cannot.
      assert.notEqual(worker.managed, managed);
      if (executionMode === "host-unrestricted") assert.notEqual(first.pid, second.pid);
      assert.equal(accountHash(), savedAccount);
      await call("browser_stop", { session: launch.session, confirm: true });
      console.log(JSON.stringify({ executionMode, releasedAfterMs, passiveReads, profileReleased: true,
        workerRetired: true, differentSettingsRelaunched: true, accountUnchanged: true }));
    } finally {
      await browserPanelCall(project, viewer, "close_panel").catch(() => {});
      await stopBrowserServices(project);
      if (executionMode === "project-isolated") await projectContainers.removeProject(project);
      await flushSecurityAuditLogs();
      if (existsSync(project)) rmSync(project, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  })));
});
