import test from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../resources/apps/pinory-browser");
const root = mkdtempSync(join(tmpdir(), "pi-browser-mcp-"));

test.after(() => rmSync(root, { recursive: true, force: true }));

test("MCP server initializes and lists browser tools", async () => {
  const skillDirectory = join(root, "userdata", ".pi", "skills", "inspect-mcp", "references");
  mkdirSync(skillDirectory, { recursive: true });
  writeFileSync(join(skillDirectory, "workflow.json"), JSON.stringify({ version: 1, name: "MCP Inspect", parameters: {}, steps: [], outputs: {} }));
  const client = new Client({ name: "browser-test", version: "1.0.0" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
  const transport = new StdioClientTransport({ command: process.execPath, args: [resolve(pluginRoot, "mcp/server.mjs")], cwd: pluginRoot,
    env: { ...process.env, PINORY_AGENT_DIR: join(root, "userdata", ".pi"), PINORY_PROJECT_DIR: root } });
  test.after(() => client.close());
  await client.connect(transport);
  const initialized = { serverInfo: client.getServerVersion() };
  const listed = await client.listTools();
  const call = (name, args = {}) => client.callTool({ name, arguments: args });
  const environment = await call("browser_environment");
  const accounts = await call("account_list");
  const missingState = await call("browser_state", { session: "missing" });
  const inspected = await call("workflow_skill_inspect", { skill: "inspect-mcp" });
  const mismatch = await call("workflow_replay", { session: "unused", skill: "inspect-mcp", workflowHash: "0".repeat(64) });

  assert.equal(initialized.serverInfo.name, "pinory-browser");
  assert.equal(initialized.serverInfo.version, JSON.parse(readFileSync(join(pluginRoot, "app.json"), "utf8")).version);
  assert.ok(listed.tools.some((tool) => tool.name === "browser_state"));
  assert.ok(listed.tools.some((tool) => tool.name === "browser_identity_probe"));
  assert.ok(listed.tools.some((tool) => tool.name === "fingerprint_seed_search"));
  assert.ok(listed.tools.some((tool) => tool.name === "canvas_consistency_probe"));
  assert.ok(listed.tools.some((tool) => tool.name === "browser_job_status"));
  assert.ok(listed.tools.some((tool) => tool.name === "browser_job_cancel"));
  assert.equal(listed.tools.length, 59);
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
