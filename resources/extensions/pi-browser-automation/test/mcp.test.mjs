import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const root = mkdtempSync(join(tmpdir(), "pi-browser-mcp-"));

test.after(() => rmSync(root, { recursive: true, force: true }));

test("MCP server initializes and lists browser tools", async () => {
  const child = spawn(process.execPath, [resolve(pluginRoot, "mcp/server.mjs")], {
    cwd: pluginRoot,
    env: { ...process.env, PI_BROWSER_AUTOMATION_PI_ROOT: root },
    stdio: ["pipe", "pipe", "pipe"]
  });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const responses = [];
  lines.on("line", (line) => responses.push(JSON.parse(line)));
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })}\n`);
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })}\n`);
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "browser_environment", arguments: {} } })}\n`);
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "account_list", arguments: {} } })}\n`);
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "browser_state", arguments: { session: "missing" } } })}\n`);
  const deadline = Date.now() + 10000;
  while (responses.length < 5 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25));
  child.kill();
  assert.equal(responses[0].result.serverInfo.name, "pi-browser-automation");
  assert.equal(responses[0].result.serverInfo.version, "0.20.0");
  assert.ok(responses[1].result.tools.some((tool) => tool.name === "browser_state"));
  assert.ok(responses[1].result.tools.some((tool) => tool.name === "browser_identity_probe"));
  assert.ok(responses[1].result.tools.some((tool) => tool.name === "fingerprint_seed_search"));
  assert.ok(responses[1].result.tools.some((tool) => tool.name === "canvas_consistency_probe"));
  assert.ok(responses[1].result.tools.some((tool) => tool.name === "browser_job_status"));
  assert.ok(responses[1].result.tools.some((tool) => tool.name === "browser_job_cancel"));
  assert.equal(responses[1].result.tools.length, 56);
  for (const name of [
    "browser_hover", "browser_double_click", "browser_right_click", "browser_press_key", "browser_select_option", "browser_check", "browser_uncheck", "browser_drag_drop", "browser_scroll_into_view", "browser_download_wait", "browser_popup_wait",
    "workflow_get", "workflow_validate", "workflow_save", "workflow_delete", "workflow_dry_run", "workflow_trace", "workflow_promote_trace", "workflow_resume", "workflow_import", "workflow_run_list", "workflow_run_result"
  ]) {
    assert.ok(responses[1].result.tools.some((tool) => tool.name === name), `missing tool ${name}`);
  }
  const replayTool = responses[1].result.tools.find((tool) => tool.name === "workflow_replay");
  assert.equal(replayTool.inputSchema.properties.parameterSetId.pattern, "^[a-f0-9]{32}$");
  assert.deepEqual(replayTool.inputSchema.properties.skillScope.enum, ["global", "project"]);
  assert.match(replayTool.inputSchema.properties.workflowFile.pattern, /references/);
  const typeTool = responses[1].result.tools.find((tool) => tool.name === "browser_type");
  assert.deepEqual(typeTool.inputSchema.properties.typingStyle.enum, ["natural", "precise"]);
  assert.equal(typeTool.inputSchema.properties.secretRef.properties.source.const, "provider");
  assert.deepEqual(typeTool.inputSchema.properties.field.enum, ["secret", "username"]);
  assert.equal(Object.hasOwn(typeTool.inputSchema.properties.field, "default"), false);
  assert.equal(typeTool.inputSchema.properties.allowPlaintext.default, false);
  assert.deepEqual(typeTool.inputSchema.properties.secretRef.required, ["source", "provider", "id"]);
  assert.match(responses[2].result.content[0].text, /"node"/);
  assert.deepEqual(responses[3].result.structuredContent, { items: [] });
  assert.equal(responses[3].result.content[0].text, "[]");
  assert.equal(responses[4].result.isError, true);
  assert.match(responses[4].result.content[0].text, /unknown session/);
  assert.match(responses[4].result.structuredContent.error, /unknown session/);
});
