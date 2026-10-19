import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { readTaskSettings, taskSettingsPath, writeTaskSettings } from "../../../resources/apps/pinory-tasks/runtime/lib/task-settings.ts";

test("App settings stay in project data and preserve host files and unedited fields", t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-task-settings-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const a = join(root, "a"), b = join(root, "b");
  const hostPath = join(a, ".pi/settings.json");
  mkdirSync(dirname(hostPath), { recursive: true });
  const host = '{"apps":{"entries":{"pinory-tasks":{"config":{"tickIntervalMs":17000}}}},"other":true}\n';
  writeFileSync(hostPath, host);
  const defaults = readTaskSettings(a);
  assert.equal(existsSync(taskSettingsPath(a)), false);
  writeTaskSettings(a, { heartbeat: { enabled: true, prompt: "Project A prompt", conditions: { daysOfWeek: [1] } } });
  const current = readTaskSettings(a);
  assert.equal(current.heartbeat.prompt, "Project A prompt");
  assert.equal(current.heartbeat.intervalMs, defaults.heartbeat.intervalMs);
  assert.equal("dream" in current, false);
  assert.equal(readFileSync(hostPath, "utf8"), host);
  assert.equal(taskSettingsPath(a), join(a, ".pi/data/app.pinory-tasks/settings.json"));
  assert.deepEqual(readTaskSettings(b), defaults);
  writeTaskSettings(a, { heartbeat: { conditions: {} } });
  assert.deepEqual(readTaskSettings(a).heartbeat.conditions, {});
  writeTaskSettings(a, { heartbeat: { resetPrompt: true } });
  assert.equal(readTaskSettings(a).heartbeat.prompt, defaults.heartbeat.prompt);
  writeTaskSettings(b, { heartbeat: { prompt: "Project B prompt" } });
  assert.equal(existsSync(join(b, ".pi/settings.json")), false);
  assert.equal(readTaskSettings(a).heartbeat.prompt, defaults.heartbeat.prompt);
  const file = taskSettingsPath(a);
  writeFileSync(file, JSON.stringify({ ...readTaskSettings(a), dream: { enabled: true, prompt: "obsolete" } }));
  assert.equal("dream" in readTaskSettings(a), false);
});

test("invalid business patches and corrupt settings fail without partial writes", t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-task-settings-invalid-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeTaskSettings(root, { heartbeat: { prompt: "Keep me" } });
  const file = taskSettingsPath(root), saved = readFileSync(file, "utf8");
  for (const patch of [
    { tickIntervalMs: 5000, heartbeat: { enabled: true } },
    { heartbeat: { enabled: true }, dream: { intervalMs: 0 } },
    { heartbeat: { conditions: { timeWindows: [{ start: "24:00", end: "06:00" }] } } },
    { heartbeat: { conditions: { daysOfWeek: [7] } } },
    { heartbeat: { conditions: { retryAfterMs: 1 } } },
    { heartbeat: { prompt: " " } },
    { dream: { unknown: true } }
  ]) {
    assert.throws(() => writeTaskSettings(root, patch));
    assert.equal(readFileSync(file, "utf8"), saved);
  }
  for (const content of ['{"heartbeat":', '{"heartbeat":{"enabled":"yes"}}']) {
    writeFileSync(file, content);
    assert.throws(() => writeTaskSettings(root, { dream: { enabled: true } }));
    assert.equal(readFileSync(file, "utf8"), content);
  }
});
