import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readCompactionSettingsSummary, updateCompactionSettings } from "./compaction-settings.ts";

test("compaction settings keep Pi defaults and merge project Pinory overrides", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-compaction-"));
  const agentDir = join(root, "agent");
  const project = join(root, "project");
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(join(project, ".pi"), { recursive: true });
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ compaction: { reserveTokens: 8192 }, pinory: { compaction: { absoluteTokenLimit: 90000 } } }));
  writeFileSync(join(project, ".pi", "settings.json"), JSON.stringify({ compaction: { keepRecentTokens: 12000 }, pinory: { compaction: { absoluteTokenLimit: 0 } } }));

  const summary = readCompactionSettingsSummary(project, agentDir);
  assert.equal(summary.effective.enabled, true);
  assert.equal(summary.effective.reserveTokens, 8192);
  assert.equal(summary.effective.keepRecentTokens, 12000);
  assert.equal(summary.effective.absoluteTokenLimit, 0);
});

test("updating compaction settings preserves unrelated settings", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-compaction-"));
  const agentDir = join(root, "agent");
  const project = join(root, "project");
  const settingsPath = join(project, ".pi", "settings.json");
  mkdirSync(join(project, ".pi"), { recursive: true });
  writeFileSync(settingsPath, JSON.stringify({ defaultModel: "keep-me", plugins: { entries: { demo: { enabled: true } } } }));

  updateCompactionSettings({ cwd: project, agentDir, scope: "project", enabled: false, absoluteTokenLimit: 50000 });
  const saved = JSON.parse(readFileSync(settingsPath, "utf8")) as Record<string, any>;
  assert.equal(saved.defaultModel, "keep-me");
  assert.equal(saved.plugins.entries.demo.enabled, true);
  assert.equal(saved.compaction.enabled, false);
  assert.equal(saved.pinory.compaction.absoluteTokenLimit, 50000);
});
