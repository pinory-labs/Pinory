import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DEFAULT_COMPACTION_SETTINGS, SettingsManager, shouldCompact } from "@earendil-works/pi-coding-agent";
import { resolveCompactionSettings } from "./compaction-settings.ts";

test("legacy Pinory token limits cannot change Pi's model-based compaction threshold", (t) => {
  const root = mkdtempSync(join(tmpdir(), "pinory-compaction-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const agentDir = join(root, "agent");
  const project = join(root, "project");
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(join(project, ".pi"), { recursive: true });
  const globalPath = join(agentDir, "settings.json");
  const projectPath = join(project, ".pi", "settings.json");
  const globalJson = JSON.stringify({ custom: "preserved", pinory: { compaction: { absoluteTokenLimit: 1000 } } });
  const projectJson = JSON.stringify({ pinory: { compaction: { absoluteTokenLimit: 2000, failureCooldownMs: 5000 } } });
  writeFileSync(globalPath, globalJson);
  writeFileSync(projectPath, projectJson);

  const manager = SettingsManager.create(project, agentDir, { projectTrusted: true });
  const settings = resolveCompactionSettings(manager, project, agentDir);
  assert.equal(settings.enabled, DEFAULT_COMPACTION_SETTINGS.enabled);
  assert.equal(settings.reserveTokens, DEFAULT_COMPACTION_SETTINGS.reserveTokens);
  assert.equal(settings.keepRecentTokens, DEFAULT_COMPACTION_SETTINGS.keepRecentTokens);
  assert.equal("absoluteTokenLimit" in settings, false);
  assert.equal(settings.failureCooldownMs, 5000);
  assert.equal(shouldCompact(50_000, 128_000, settings), false);
  assert.equal(shouldCompact(112_000, 128_000, settings), true);
  assert.equal(shouldCompact(112_000, 256_000, settings), false);
  assert.equal(readFileSync(globalPath, "utf8"), globalJson);
  assert.equal(readFileSync(projectPath, "utf8"), projectJson);
});

test("native Pi settings and model overrides are resolved by Pi itself", (t) => {
  const root = mkdtempSync(join(tmpdir(), "pinory-compaction-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const agentDir = join(root, "agent");
  const project = join(root, "project");
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(join(project, ".pi"), { recursive: true });
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ compaction: { reserveTokens: 8192 } }));
  writeFileSync(join(project, ".pi", "settings.json"), JSON.stringify({ compaction: {
    keepRecentTokens: 12000,
    modelOverrides: { "fixture/chat": { reserveTokens: 4096 } }
  } }));

  const manager = SettingsManager.create(project, agentDir, { projectTrusted: true });
  const settings = resolveCompactionSettings(manager, project, agentDir, { provider: "fixture", id: "chat" });
  assert.equal(settings.reserveTokens, 4096);
  assert.equal(settings.keepRecentTokens, 12000);
  assert.equal(resolveCompactionSettings(manager, project, agentDir).reserveTokens, 8192);
});
