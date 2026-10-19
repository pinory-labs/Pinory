import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const pluginRoot = new URL("../../resources/extensions/pinory-browser/", import.meta.url);
const skillRoot = new URL("skills/pinory-browser/", pluginRoot);

test("pinory-browser Skill is owned by the plugin with the same id", () => {
  const manifest = JSON.parse(readFileSync(new URL("plugin.json", pluginRoot), "utf8"));
  assert.deepEqual(manifest.skills, ["./skills"]);
  assert.equal(readFileSync(new URL("SKILL.md", skillRoot), "utf8").match(/^name: (.+)$/m)?.[1], manifest.id);
  assert.equal(existsSync(new URL("skills/browser-automation/SKILL.md", pluginRoot)), false);
  assert.equal(existsSync(new URL("../../resources/skills/browser-automation/", import.meta.url)), false);
});

test("skill preserves Canvas audit priorities and authenticated-account safety", () => {
  const skill = readFileSync(new URL("SKILL.md", skillRoot), "utf8");
  const guide = readFileSync(new URL("references/canvas-audit.md", skillRoot), "utf8");
  assert.match(skill, /references\/canvas-audit\.md/);
  assert.match(guide, /Do not inject hooks.*real authenticated account Profile/);
  assert.match(guide, /does not prove the site never reads Canvas/);
});

test("skill keeps mode routing compact and delegates detailed guidance", () => {
  const skill = readFileSync(new URL("SKILL.md", skillRoot), "utf8");
  const interactionGuide = readFileSync(new URL("references/interaction-behavior.md", skillRoot), "utf8");
  const modeGuide = readFileSync(new URL("references/workflow-modes.md", skillRoot), "utf8");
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
