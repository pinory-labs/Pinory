import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../resources/extensions/pinory-browser");
const root = mkdtempSync(join(tmpdir(), "pi-browser-mcp-"));

test.after(() => rmSync(root, { recursive: true, force: true }));

test("MCP server initializes and lists browser tools", async () => {
  const skillDirectory = join(root, "userdata", ".pi", "skills", "inspect-mcp", "references");
  mkdirSync(skillDirectory, { recursive: true });
  writeFileSync(join(skillDirectory, "workflow.json"), JSON.stringify({ version: 1, name: "MCP Inspect", parameters: {}, steps: [], outputs: {} }));
  const child = spawn(process.execPath, [resolve(pluginRoot, "mcp/server.mjs")], {
    cwd: pluginRoot,
    env: { ...process.env, PINORY_AGENT_DIR: join(root, "userdata", ".pi"), PINORY_PROJECT_DIR: root },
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
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "workflow_skill_inspect", arguments: { skill: "inspect-mcp" } } })}\n`);
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "workflow_replay", arguments: { session: "unused", skill: "inspect-mcp", workflowHash: "0".repeat(64) } } })}\n`);
  const deadline = Date.now() + 10000;
  while (responses.length < 7 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25));
  child.kill();

  const byId = new Map(responses.map((response) => [response.id, response]));
  const initialized = byId.get(1).result;
  const listed = byId.get(2).result;
  const environment = byId.get(3).result;
  const accounts = byId.get(4).result;
  const missingState = byId.get(5).result;
  const inspected = byId.get(6).result;
  const mismatch = byId.get(7).result;

  assert.equal(initialized.serverInfo.name, "pinory-browser");
  assert.equal(initialized.serverInfo.version, "0.22.4");
  assert.ok(listed.tools.some((tool) => tool.name === "browser_state"));
  assert.ok(listed.tools.some((tool) => tool.name === "browser_identity_probe"));
  assert.ok(listed.tools.some((tool) => tool.name === "fingerprint_seed_search"));
  assert.ok(listed.tools.some((tool) => tool.name === "canvas_consistency_probe"));
  assert.ok(listed.tools.some((tool) => tool.name === "browser_job_status"));
  assert.ok(listed.tools.some((tool) => tool.name === "browser_job_cancel"));
  assert.equal(listed.tools.length, 58);
  for (const name of [
    "browser_hover", "browser_double_click", "browser_right_click", "browser_press_key", "browser_select_option", "browser_check", "browser_uncheck", "browser_drag_drop", "browser_scroll_into_view", "browser_download_wait", "browser_popup_wait",
    "workflow_get", "workflow_validate", "workflow_save", "workflow_delete", "workflow_dry_run", "workflow_skill_inspect", "workflow_locator_probe", "workflow_trace", "workflow_promote_trace", "workflow_resume", "workflow_import", "workflow_run_list", "workflow_run_result"
  ]) {
    assert.ok(listed.tools.some((tool) => tool.name === name), `missing tool ${name}`);
  }
  const replayTool = listed.tools.find((tool) => tool.name === "workflow_replay");
  assert.equal(replayTool.inputSchema.properties.parameterSetId.pattern, "^[a-f0-9]{32}$");
  assert.deepEqual(replayTool.inputSchema.properties.skillScope.enum, ["global", "project"]);
  assert.match(replayTool.inputSchema.properties.workflowFile.pattern, /references/);
  assert.match(replayTool.inputSchema.properties.workflowHash.description, /stable-json-v1/);
  assert.match(replayTool.inputSchema.properties.workflowHash.description, /NOT the SHA-256 of raw file bytes/);
  const inspectTool = listed.tools.find((tool) => tool.name === "workflow_skill_inspect");
  assert.deepEqual(inspectTool.inputSchema.required, ["skill"]);
  assert.equal(Object.hasOwn(inspectTool.inputSchema.properties, "confirm"), false);
  const typeTool = listed.tools.find((tool) => tool.name === "browser_type");
  assert.deepEqual(typeTool.inputSchema.properties.typingStyle.enum, ["natural", "precise"]);
  assert.equal(typeTool.inputSchema.properties.secretRef.properties.source.const, "provider");
  assert.deepEqual(typeTool.inputSchema.properties.field.enum, ["secret", "username"]);
  assert.equal(Object.hasOwn(typeTool.inputSchema.properties.field, "default"), false);
  assert.equal(typeTool.inputSchema.properties.allowPlaintext.default, false);
  assert.deepEqual(typeTool.inputSchema.properties.secretRef.required, ["source", "provider", "id"]);

  assert.match(environment.content[0].text, /"node"/);
  assert.deepEqual(accounts.structuredContent, { items: [] });
  assert.equal(accounts.content[0].text, "[]");
  assert.equal(missingState.isError, true);
  assert.match(missingState.content[0].text, /unknown session/);
  assert.match(missingState.structuredContent.error, /unknown session/);
  assert.equal(missingState.structuredContent.tool, "browser_state");
  assert.equal(missingState.structuredContent.phase, "action");
  assert.equal(inspected.isError, false);
  assert.equal(inspected.structuredContent.valid, true);
  assert.equal(inspected.structuredContent.hashAlgorithm, "sha256(stable-json-v1)");
  assert.match(inspected.structuredContent.workflowHash, /^[a-f0-9]{64}$/);
  assert.equal(mismatch.isError, true);
  assert.equal(mismatch.structuredContent.code, "WORKFLOW_SKILL_HASH_MISMATCH");
  assert.equal(mismatch.structuredContent.suppliedHash, "0".repeat(64));
  assert.equal(mismatch.structuredContent.actualHash, inspected.structuredContent.workflowHash);
  assert.equal(mismatch.structuredContent.hashAlgorithm, "sha256(stable-json-v1)");
  assert.match(mismatch.structuredContent.recoveryHint, /workflow_skill_inspect/);
  assert.match(mismatch.content[0].text, /suppliedHash: 0{64}/);
  assert.match(mismatch.content[0].text, new RegExp(`actualHash: ${inspected.structuredContent.workflowHash}`));
  assert.match(mismatch.content[0].text, /recoveryHint: Run workflow_skill_inspect/);
});
