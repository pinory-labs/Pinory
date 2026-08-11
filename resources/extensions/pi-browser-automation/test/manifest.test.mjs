import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("plugin manifest declares a bundled Skill and lazy MCP server", () => {
  const manifest = JSON.parse(readFileSync(new URL("../plugin.json", import.meta.url), "utf8"));
  assert.equal(manifest.id, "pi-browser-automation");
  assert.equal(manifest.lifecycle, "lazy");
  assert.equal(manifest.version, "0.22.4");
  const packageManifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const serverSource = readFileSync(new URL("../mcp/server.mjs", import.meta.url), "utf8");
  assert.equal(packageManifest.version, manifest.version);
  assert.match(serverSource, new RegExp(`version: "${manifest.version.replaceAll(".", "\\.")}"`));
  assert.deepEqual(manifest.skills, ["./skills/browser-automation/SKILL.md"]);
  assert.deepEqual(manifest.uiPanels, [{
    placement: "right",
    id: "browser",
    label: "浏览器",
    entry: "./ui/browser-panel.html",
    icon: "browser",
    order: 100
  }]);
  assert.deepEqual(manifest.serverApis["browser-panel"], {
    entry: "./lib/panel-api.mjs",
    handler: "handleBrowserPanelApi"
  });
  assert.deepEqual(manifest.secrets, {
    permissions: [{
      secretRefProvider: "*",
      actions: ["browser_type"]
    }]
  });
  assert.equal(manifest.mcp.servers.browser.transport, "stdio");
  assert.equal(manifest.mcp.servers.browser.requestTimeoutMs, 120000);
  assert.equal(manifest.mcp.servers.browser.toolTimeouts.workflow_replay, 3660000);
  assert.equal(manifest.mcp.servers.browser.toolTimeouts.workflow_resume, 3660000);
  assert.equal(manifest.mcp.servers.browser.toolTimeouts.canvas_consistency_probe, 600000);
  assert.equal(manifest.mcp.servers.browser.restartMaxAttempts, 2);
  const panelCss = readFileSync(new URL("../ui/browser-panel.css", import.meta.url), "utf8");
  assert.match(panelCss, /\[hidden\]\s*\{\s*display:\s*none\s*!important;/);
});

test("skill preserves Canvas audit priorities and authenticated-account safety", () => {
  const skill = readFileSync(new URL("../skills/browser-automation/SKILL.md", import.meta.url), "utf8");
  const guide = readFileSync(new URL("../skills/browser-automation/references/canvas-audit.md", import.meta.url), "utf8");
  assert.match(skill, /references\/canvas-audit\.md/);
  assert.match(guide, /Do not inject hooks.*real authenticated account Profile/);
  assert.match(guide, /does not prove the site never reads Canvas/);
});

test("skill keeps mode routing compact and delegates detailed guidance", () => {
  const skill = readFileSync(new URL("../skills/browser-automation/SKILL.md", import.meta.url), "utf8");
  const interactionGuide = readFileSync(new URL("../skills/browser-automation/references/interaction-behavior.md", import.meta.url), "utf8");
  const modeGuide = readFileSync(new URL("../skills/browser-automation/references/workflow-modes.md", import.meta.url), "utf8");
  assert.ok(Buffer.byteLength(skill, "utf8") < 5000, "model-facing SKILL.md must stay compact");
  assert.match(skill, /\*\*Explore\*\*/);
  assert.match(skill, /\*\*Workflow\*\*/);
  assert.match(skill, /references\/workflow-modes\.md/);
  assert.match(skill, /references\/interaction-behavior\.md/);
  assert.match(modeGuide, /every state read and action consumes context/);
  assert.match(modeGuide, /Token cost does not grow with batch size/);
  assert.match(interactionGuide, /do not make automation undetectable|do not reproduce every operating-system input detail/i);
  assert.match(interactionGuide, /Avoid direct deep-link navigation/);
  assert.match(interactionGuide, /Sensitive input is forced to `precise`/);
  assert.match(interactionGuide, /Do not add random delays everywhere/);
});
