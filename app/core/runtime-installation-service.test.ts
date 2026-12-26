import assert from "node:assert/strict";
import test, { after } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWhitelistedDownload, manageRuntime } from "./runtime-installation-service.ts";
import { writeProjectRuntimeSettings } from "./project-settings.ts";
import { flushSecurityAuditLogs } from "./security/audit.ts";
import { withSecurityContext } from "./security/context.ts";

const root = mkdtempSync(join(tmpdir(), "pinory-runtime-manager-"));
after(async () => { await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true }); });

test("runtime catalog and missing status use the project's execution target without starting downloads", async () => {
  writeProjectRuntimeSettings(root, { approvalMode: "trusted", executionMode: "project-isolated" });
  const catalog = await manageRuntime({ projectDir: root }, { action: "catalog" }) as any;
  assert.equal(catalog.target.platform, "linux");
  assert.ok(catalog.components.some((item: any) => item.id === "node" && item.supported));
  assert.ok(catalog.components.some((item: any) => item.id === "tools/rg" && item.supported));
  assert.ok(catalog.components.some((item: any) => item.id === "browsers/obscura" && item.supported));
  const rust = catalog.components.find((item: any) => item.id === "rust");
  assert.deepEqual(rust.buildTargets, ["wasm32-unknown-unknown"]);
  assert.equal(rust.supported, process.platform === "linux");
  const wasm = await manageRuntime({ projectDir: root }, { action: "status", component: "rust",
    version: "=0.0.0", buildTarget: "wasm32-unknown-unknown" }) as any;
  assert.equal(wasm.status, "missing");
  assert.equal(wasm.buildTarget, "wasm32-unknown-unknown");
  const browser = await manageRuntime({ projectDir: root }, { action: "status", component: "browsers/obscura", version: "=0.0.0" }) as any;
  assert.equal(browser.target.platform, "linux");
  assert.equal(browser.status, "missing");
  const status = await manageRuntime({ projectDir: root }, { action: "status", component: "node", version: "=0.0.0" }) as any;
  assert.deepEqual(status, {
    component: "node", requirement: "=0.0.0", target: { platform: "linux", arch: process.arch }, status: "missing"
  });
});

test("runtime install rejects read-only and delegated callers before creating jobs", async () => {
  await assert.rejects(withSecurityContext({ projectDir: root, constraints: { readOnly: true } },
    () => manageRuntime({ projectDir: root }, { action: "install", component: "node" })), /只允许读取/);
  await assert.rejects(withSecurityContext({ projectDir: root, chain: [{ kind: "project", id: root }, { kind: "plugin", id: "fixture" }] },
    () => manageRuntime({ projectDir: root }, { action: "catalog" })), /仅供项目 Agent/);
  await assert.rejects(manageRuntime({ projectDir: root }, { action: "install", component: "arbitrary" }),
    /not in the Pinory allowlist/);
  await assert.rejects(manageRuntime({ projectDir: root }, { action: "install", component: "rust", buildTarget: "other" }),
    /Unsupported build target/);
  await assert.rejects(manageRuntime({ projectDir: root }, { action: "install", component: "node", buildTarget: "wasm32-unknown-unknown" }),
    /Unsupported build target/);
});

test("an installation request returns a project-scoped job ID and status reports its terminal failure", async () => {
  const initial = await withSecurityContext({ projectDir: root, constraints: { network: "deny" } },
    () => manageRuntime({ projectDir: root }, { action: "install", component: "node", version: "=0.0.0" })) as any;
  assert.equal(initial.component, "node");
  assert.ok(initial.id);
  assert.ok(["authorizing", "failed"].includes(initial.status));

  let status: any;
  const deadline = Date.now() + 3000;
  do {
    status = await manageRuntime({ projectDir: root }, { action: "status", jobId: initial.id });
    if (status.status === "failed") break;
    await new Promise(resolve => setTimeout(resolve, 10));
  } while (Date.now() < deadline);
  assert.equal(status.status, "failed");
  assert.match(status.error, /禁止直接联网/);
  await assert.rejects(manageRuntime({ projectDir: root + "-other" }, { action: "status", jobId: initial.id }),
    /job not found/);
});

test("runtime downloads validate every redirect against the component's exact HTTPS origins", async () => {
  const calls: string[] = [];
  const fetchSource = async (url: URL, options: RequestInit) => {
    calls.push(url.origin);
    assert.equal(options.redirect, "manual");
    if (url.origin === "https://github.com") return new Response(null, {
      status: 302, headers: { location: "https://release-assets.githubusercontent.com/archive" }
    });
    return new Response("verified bytes");
  };
  const download = createWhitelistedDownload([
    "https://github.com", "https://release-assets.githubusercontent.com"
  ], fetchSource);
  const response = await download("https://github.com/vendor/repo/releases/download/v1/archive");
  assert.equal(await response.text(), "verified bytes");
  assert.deepEqual(calls, ["https://github.com", "https://release-assets.githubusercontent.com"]);
  await assert.rejects(download("https://example.com/archive"), /not registered/);
  const blockedRedirect = createWhitelistedDownload(["https://github.com"], async () =>
    new Response(null, { status: 302, headers: { location: "https://example.com/escape" } }));
  await assert.rejects(blockedRedirect("https://github.com/archive"), /not registered/);
  const insecure = createWhitelistedDownload(["http://example.com"], async () => new Response("no"));
  await assert.rejects(insecure("http://example.com/archive"), /not registered/);
});
