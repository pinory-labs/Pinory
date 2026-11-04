import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, chmodSync, chownSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveContainerEngine } from "../../core/security/sandbox/container-engine.ts";
import { runContainerCommand } from "../../core/security/sandbox/container-command.ts";
import { projectContainers } from "../../core/security/sandbox/project-containers.ts";
import { browserCall, browserPanelCall, stopBrowserServices } from "./service.ts";
import { writeProjectRuntimeSettings } from "../../core/project-settings.ts";
import { withSecurityContext } from "../../core/security/context.ts";
import { flushSecurityAuditLogs } from "../../core/security/audit.ts";

test("project environment owns Worker, Chrome and display and survives browser service shutdown", { skip: process.env.PINORY_BROWSER_RUNNER_E2E !== "1", timeout: 90000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-browser-runner-")), data = join(root, ".pi/data");
  mkdirSync(data, { recursive: true }); chmodSync(root, 0o755);
  if (process.getuid?.() === 0) chownSync(data, 65532, 65532);
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await withSecurityContext({ projectDir: root, constraints: { roots: [root], network: "deny" } }, () => browserCall(root, name, args));
    assert.equal(Boolean(result.isError), false, JSON.stringify(result.structuredContent)); return result.structuredContent as any;
  };
  try {
    writeProjectRuntimeSettings(root, { approvalMode: "off", executionMode: "project-isolated" });
    const browserPath = process.env.PINORY_BROWSER_RUNNER_BROWSER_PATH;
    const mode = browserPath ? "fingerprint" : "chrome";
    await call("account_save", { accountId: "default", mode, ...(browserPath ? { browserPath, fingerprintSeed: 2048069166 } : {}), viewport: { width: 800, height: 600 }, confirm: true });
    const launched = await call("browser_launch", { session: "strict", accountId: "default", headed: true, url: "about:blank", confirm: true });
    assert.equal(launched.mode, mode);
    const panel = await withSecurityContext({ projectDir: root, constraints: { roots: [root], network: "deny" } },
      () => browserPanelCall(root, "strict-viewer", "bootstrap"));
    assert.equal(panel.display.backend, "rfb");
    const runtime = resolveContainerEngine(); assert.ok(runtime);
    const command = async (...args: string[]) => {
      const result = await runContainerCommand(runtime, args, 15000);
      assert.equal(result.code, 0, result.stderr); assert.equal(Boolean(result.timedOut), false);
      return result.stdout ?? "";
    };
    const owned = projectContainers.status().filter(entry => entry.project === root);
    assert.equal(owned.length, 1, "Browser requests reuse their project environment");
    const container = JSON.parse(await command("inspect", owned[0]!.name))[0];
    assert.equal(container.Config.User, "65532:65532");
    assert.equal(container.HostConfig.ReadonlyRootfs, true);
    assert.equal(container.HostConfig.Privileged, false);
    assert.equal(container.HostConfig.NetworkMode, "none");
    assert.ok(container.HostConfig.CapDrop.includes("ALL"));
    assert.ok(container.HostConfig.SecurityOpt.some((s: string) => s.startsWith("no-new-privileges")));
    assert.equal(container.Mounts.find((m: any) => m.Destination === "/workspace").RW, true);
    assert.equal(container.Mounts.some((m: any) => m.Destination === "/workspace/.pi"), false);
    const processes = await command("top", container.Id, "-eo", "pid,comm");
    assert.match(processes, /node/); assert.match(processes, /chrome|chromium/); assert.match(processes, /Xvnc/);
    await call("workflow_save", { confirm: true, workflow: { version: 1, name: "runner-page-ready", steps: [
      { id: "page-ready", type: "waitForSelector", selector: "html" }
    ] } });
    const replay = await call("workflow_replay", { session: "strict", name: "runner-page-ready" });
    assert.equal(replay.status, "completed");
    assert.equal(replay.completedSteps, 1);
    for (let attempt = 0; attempt < 3; attempt++) await call("browser_state", { session: "strict", maxElements: 5 });
    console.log(JSON.stringify({ actualRunner: true, nonRoot: true, readOnlyRoot: true, network: "none", capDrop: "ALL", fullProject: true, workerBrowserDesktopTogether: true }));
    await call("browser_stop", { session: "strict", confirm: true });
    await stopBrowserServices(root);
    assert.equal((await command("inspect", "--format", "{{.State.Running}}", container.Id)).trim(), "true", "An idle project environment remains reusable");
    assert.equal(projectContainers.status().find(entry => entry.project === root)?.active, 0);
    await projectContainers.replaceProjectEnvironment(root);
    assert.equal((await command("ps", "-aq", "--filter", `id=${container.Id}`)).trim(), "");
  } finally {
    await stopBrowserServices(root);
    await projectContainers.removeProject(root);
    await flushSecurityAuditLogs();
    rmSync(root, { recursive: true, force: true });
  }
});
