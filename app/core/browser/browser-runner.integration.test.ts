import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, chmodSync, chownSync, rmSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { browserCall, browserPanelCall, stopBrowserServices } from "./service.ts";
import { writeProjectRuntimeSettings } from "../project-settings.ts";
import { withSecurityContext } from "../security/context.ts";

test("strict Docker Runner owns Worker, Chrome and Hermes display with network disabled", { skip: process.platform !== "linux" || process.env.PINORY_BROWSER_RUNNER_E2E !== "1", timeout: 90000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-browser-runner-")), data = join(root, ".pi/data");
  mkdirSync(data, { recursive: true }); chmodSync(root, 0o755);
  if (process.getuid?.() === 0) chownSync(data, 65532, 65532);
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await withSecurityContext({ projectDir: root, constraints: { roots: [root], network: "deny" } }, () => browserCall(root, name, args));
    assert.equal(Boolean(result.isError), false, JSON.stringify(result.structuredContent)); return result.structuredContent as any;
  };
  try {
    writeProjectRuntimeSettings(root, { approvalMode: "off", executionProfile: "isolated-strict" });
    const fingerprintFixture = process.env.PINORY_BROWSER_RUNNER_FINGERPRINT_FIXTURE;
    if (fingerprintFixture) cpSync(fingerprintFixture, join(root, "test-browser"), { recursive: true });
    const mode = fingerprintFixture ? "fingerprint" : "chrome";
    await call("account_save", { accountId: "default", mode, ...(fingerprintFixture ? { browserPath: "/workspace/test-browser/chrome", fingerprintSeed: 2048069166 } : {}), viewport: { width: 800, height: 600 }, confirm: true });
    const launched = await call("browser_launch", { session: "strict", accountId: "default", headed: true, url: "about:blank", confirm: true });
    assert.equal(launched.mode, mode);
    const panel = await browserPanelCall(root, "strict-viewer", "bootstrap"); assert.equal(panel.display.backend, "rfb");
    const runtime = process.env.PINORY_CONTAINER_RUNTIME === "podman" ? "podman" : "docker";
    const ids = execFileSync(runtime, ["ps", "--filter", "label=com.pinory.request", "--format", "{{.ID}}"], { encoding: "utf8" }).trim().split(/\s+/).filter(Boolean);
    const containers = ids.length ? JSON.parse(execFileSync(runtime, ["inspect", ...ids], { encoding: "utf8" })) : [];
    const owned = containers.filter((c: any) => c.Mounts.some((m: any) => m.Source === root && m.Destination === "/workspace"));
    assert.equal(owned.length, 1, "One project owns exactly one Runner container");
    const container = owned[0];
    assert.equal(container.Config.User, "65532:65532");
    assert.equal(container.HostConfig.ReadonlyRootfs, true);
    assert.equal(container.HostConfig.Privileged, false);
    assert.equal(container.HostConfig.NetworkMode, "none");
    assert.ok(container.HostConfig.CapDrop.includes("ALL"));
    assert.ok(container.HostConfig.SecurityOpt.some((s: string) => s.startsWith("no-new-privileges")));
    assert.equal(container.Mounts.find((m: any) => m.Destination === "/workspace/.pi").RW, false);
    assert.equal(container.Mounts.find((m: any) => m.Destination === "/workspace/.pi/data").RW, true);
    const processes = execFileSync(runtime, ["top", container.Id, "-eo", "pid,comm"], { encoding: "utf8" });
    assert.match(processes, /node/); assert.match(processes, /chrome|chromium/); assert.match(processes, /Xvnc/);
    console.log(JSON.stringify({ actualRunner: true, nonRoot: true, readOnlyRoot: true, network: "none", capDrop: "ALL", protectedMetadata: true, workerBrowserDesktopTogether: true }));
    await call("browser_stop", { session: "strict", confirm: true });
    await stopBrowserServices(root);
    assert.equal(execFileSync(runtime, ["ps", "-aq", "--filter", `id=${container.Id}`], { encoding: "utf8" }).trim(), "", "Runner container removed after service cleanup");
  } finally { await stopBrowserServices(root); rmSync(root, { recursive: true, force: true }); }
});
