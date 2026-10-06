import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { browserCall, browserMcpConnection, browserPanelCall, stopBrowserServices } from "./service.ts";
import { writeProjectRuntimeSettings } from "../project-settings.ts";
import { projectRoot, runtimeDir } from "../paths.ts";
import { listMcpRuntimes } from "../mcp-runtime-registry.ts";
import { getSecurityRuntime } from "../security/runtime.ts";
import { withSecurityContext } from "../security/context.ts";

test("core Worker + actual Weidian workflow: two items/three SKUs, one save per SKU, old result reader, same Profile and manual handoff", { skip: process.env.PINORY_BROWSER_E2E !== "1", timeout: 180000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-browser-e2e-")), saved: any[] = [];
  const skill = join(projectRoot, "userdata/pi-20260714/.pi/skills/weidian-price-update");
  const python = process.env.PINORY_TEST_PYTHON ?? "D:/Python312/python.exe";
  const server = createServer(async (req, res) => {
    if (req.url === "/save" && req.method === "POST") {
      let data = ""; for await (const chunk of req) data += chunk; saved.push(JSON.parse(data)); res.end("{}"); return;
    }
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    if (req.url?.includes("item/list")) { res.end('<div class="header-wrap"><div class="dflex"><div class="condition-item short-item"></div><div class="condition-item short-item"></div><div class="condition-item short-item"><input></div></div></div>'); return; }
    const skus = req.url?.includes("1001") ? ["11", "12"] : ["21"];
    res.end(`<!doctype html><html><body style="padding:25px;min-height:1300px"><label><input type="checkbox">商品独立设置</label><table>${skus.map(id => `<tr><td class="el-table_2_column_17"><label class="el-radio"><input type="radio" name="scr-type-${id}" value="false" onclick="this.parentElement.classList.add('is-checked')">自定义</label></td><td class="el-table_2_column_9_column_15"><div id="in${id}l5"><input class="row-my-input" data-sku="${id}"></div></td></tr>`).join("")}</table><div class="save" role="button" style="margin-top:15px;display:inline-block;padding:8px;border:1px solid">保存</div><p id="done"></p><script>document.querySelector('.save').onclick=async()=>{const input=[...document.querySelectorAll('.row-my-input')].find(i=>i.value);await fetch('/save',{method:'POST',body:JSON.stringify({sku:input.dataset.sku,value:input.value,checked:document.querySelector('input[name="scr-type-'+input.dataset.sku+'"]').checked})});document.querySelector('#done').textContent='分销设置已完成';};</script></body></html>`);
  });
  server.listen(0, "127.0.0.1"); await new Promise<void>(r => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await browserCall(root, name, args); if (result.isError) throw new Error(JSON.stringify(result.structuredContent)); return result.structuredContent as any;
  };
  try {
    writeProjectRuntimeSettings(root, { approvalMode: "off" });
    const target = join(root, ".pi/skills/weidian-price-update"); mkdirSync(target, { recursive: true }); cpSync(join(skill, "references"), join(target, "references"), { recursive: true });
    const fixture = spawnSync(python, ["-B", join(projectRoot, "scripts/browser-retail-fixture.py"), skill, root, base], { encoding: "utf8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
    assert.equal(fixture.status, 0, fixture.stderr); const retail = JSON.parse(fixture.stdout);
    await call("account_save", { accountId: "default", mode: "fingerprint", fingerprintSeed: 2048069166, disableSpoofing: ["canvas"], allowedDomains: ["127.0.0.1"], interactionMode: "direct", confirm: true });
    const launched = await call("browser_launch", { session: "weidian-price-update", accountId: "default", headed: false, url: `${base}/pc-vue-item-list/item/list`, confirm: true });
    assert.equal(launched.mode, "fingerprint");
    const facade = browserMcpConnection(root); await facade.connect(); assert.equal((await facade.listTools()).length, 58); await facade.close();
    assert.equal(listMcpRuntimes({ cwd: root }).filter(r => r.pluginId === "pinory-browser").length, 1);
    const view = await browserPanelCall(root, "fixture-viewer", "bootstrap"); assert.ok(view.view.image.startsWith("data:image/jpeg"));
    await new Promise(r => setTimeout(r, 1600));
    await browserPanelCall(root, "fixture-viewer", "take_control");
    const denied = await browserCall(root, "browser_state", { session: "weidian-price-update" }); assert.equal(denied.isError, true);
    await browserPanelCall(root, "fixture-viewer", "release_control");
    const run = await call("workflow_replay", { session: "weidian-price-update", skill: "weidian-price-update", skillScope: "project", workflowFile: "references/browser-workflow.json", workflowHash: "e893f07db7519bc6c52b951bfdf9fdd9b7e8fbdc3fe8a9b21d8276de3d3f0965", parameterSetId: retail.parameterSetId, confirmSensitive: true, totalTimeoutMs: 3600000 });
    assert.equal(run.status, "completed"); assert.match(run.runId, /^[a-f0-9]{32}$/);
    assert.deepEqual(saved.map(s => [s.sku, s.value, s.checked]), [["11", "32.00", true], ["12", "0.37", true], ["21", "12.34", true]]);
    const disk = JSON.parse(readFileSync(join(root, ".pi/data/pi-browser-automation/workflow-runs", `${run.runId}.json`), "utf8")); assert.equal(disk.outputs.distributionResults.length, 3);
    const finish = spawnSync(python, ["-B", join(skill, "scripts/weidian_price.py"), "finish-order", "--run-path", retail.runPath, "--browser-run-id", run.runId, "--workflow-input-dir", join(root, ".pi/data/workflow-inputs")], { encoding: "utf8", env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONDONTWRITEBYTECODE: "1" } });
    assert.equal(finish.status, 0, finish.stderr); const report = JSON.parse(finish.stdout); assert.equal(report.counts.success, 3); assert.match(report.markdown, /CODE0/);
    const registry = JSON.parse(readFileSync(join(root, ".pi/data/pi-browser-automation/runtimes.json"), "utf8")); assert.equal(Object.keys(registry.runtimes).length, 0);
    // Pause in the middle of an already-running workflow, then resume the same
    // run without repeating its first click. All writes remain local fixtures.
    await call("browser_launch", { session: "handoff", accountId: "default", headed: false, url: `${base}/pc-vue-item-list/item/list`, confirm: true });
    await call("workflow_save", { confirm: true, workflow: { version: 1, name: "handoff", steps: [
      { id: "before", type: "click", selector: "input" }, { id: "pause", type: "wait", milliseconds: 4000 }, { id: "after", type: "assertExists", selector: "input" }
    ] } });
    const original = call("workflow_replay", { session: "handoff", name: "handoff", confirmSensitive: true });
    await new Promise(r => setTimeout(r, 2600));
    await browserPanelCall(root, "pause-viewer", "bootstrap");
    await browserPanelCall(root, "pause-viewer", "take_control");
    const waiting = await original; assert.equal(waiting.status, "waiting_for_user");
    assert.ok(waiting.completedSteps >= 1);
    await browserPanelCall(root, "pause-viewer", "release_control");
    const resumed = await call("workflow_resume", { session: "handoff", runId: waiting.runId, action: "retry", confirm: true, confirmSensitive: true });
    assert.equal(resumed.runId, waiting.runId); assert.equal(resumed.status, "completed");
    const resumedRecord = JSON.parse(readFileSync(join(root, ".pi/data/pi-browser-automation/workflow-runs", `${resumed.runId}.json`), "utf8"));
    assert.equal(resumedRecord.steps.filter((s: any) => s.id === "before").length, 1);
    const broker = getSecurityRuntime(root).broker;
    const grant = broker.addGrant({ effect: "allow", scope: "project", capability: "browser.control", principalId: "*", projectId: root });
    const running = browserCall(root, "browser_wait", { session: "handoff", milliseconds: 10000 });
    const cancelled = assert.rejects(running, /取消/); await new Promise(r => setTimeout(r, 300)); broker.revokeGrant(grant.id); await cancelled;
    await assert.rejects(withSecurityContext({ projectDir: root, constraints: { timeoutMs: 100 } },
      () => call("browser_wait", { session: "handoff", milliseconds: 10000 })), /取消/);
    assert.ok(await call("browser_state", { session: "handoff" }));
    await call("browser_stop", { session: "handoff", confirm: true });
  } finally { await stopBrowserServices(root); await new Promise<void>(r => server.close(() => r())); rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});
