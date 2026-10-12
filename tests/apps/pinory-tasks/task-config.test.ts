import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import "../../../app/core/extension-host-api.ts";
import { channelDataPath } from "../../../resources/extension-runtime/channel-data.ts";
import { extensionDataPath } from "../../../resources/extension-runtime/extension-data.ts";
import { createPiTask, readPiTasksConfig, writePiTasksSettings } from "../../../resources/apps/pinory-tasks/runtime/lib/task-config.ts";

test("heartbeat and dream conditions can be read, edited and cleared in the App", () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-task-conditions-"));
  try {
    mkdirSync(join(projectDir, ".pi"));
    writeFileSync(join(projectDir, ".pi", "settings.json"), JSON.stringify({ apps: { entries: { "pinory-tasks": { enabled: true } } } }));
    const heartbeat = { onlyWhenIdle: true, daysOfWeek: [1, 3], timeWindows: [{ start: "22:00", end: "06:00" }],
      requireFiles: ["README.md"], skipIfFilesExist: [".pi/paused"], requireEnv: ["READY"], skipIfEnv: ["PAUSED"], retryAfterMs: 90000 };
    const dream = { daysOfWeek: [0], retryAfterMs: 300000 };
    writePiTasksSettings(projectDir, { heartbeat: { conditions: heartbeat }, dream: { conditions: dream } });
    let config = readPiTasksConfig(projectDir);
    assert.deepEqual(config.tasks.find(task => task.id === "heartbeat")?.conditions, heartbeat);
    assert.equal(config.tasks.find(task => task.id === "dream")?.conditions.daysOfWeek?.[0], 0);
    writePiTasksSettings(projectDir, { heartbeat: { intervalMs: 60000 } });
    config = readPiTasksConfig(projectDir);
    assert.deepEqual(config.tasks.find(task => task.id === "heartbeat")?.conditions, heartbeat);
    writePiTasksSettings(projectDir, { heartbeat: { conditions: {} } });
    config = readPiTasksConfig(projectDir);
    assert.equal(config.tasks.find(task => task.id === "heartbeat")?.conditions.daysOfWeek, undefined);
    assert.equal(config.tasks.find(task => task.id === "dream")?.conditions.daysOfWeek?.[0], 0);
  } finally { rmSync(projectDir, { recursive: true, force: true }); }
});

test("reminders discover plugin and App channel providers with independent identities", () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-task-channels-"));
  try {
    const settings = { plugins: { entries: { provider: { enabled: true } } }, apps: { entries: { provider: { enabled: true }, "pinory-tasks": { enabled: true } } } };
    for (const kind of ["plugin", "app"] as const) {
      const dir = join(projectDir, ".pi", kind === "app" ? "apps" : "extensions", "provider");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${kind}.json`), JSON.stringify({ id: "provider", channels: { example: { label: "Example" } },
        ...(kind === "app" ? { mcp: { servers: { main: { transport: "streamable-http", protocolVersion: "2026-07-28", url: "http://localhost:1234/mcp" } } }, apps: [{ id: "main", label: "Provider", entry: "ui.html", server: "main", resourceUri: "ui://fixture/main.html", instanceScope: "project",   }] } : {}) }));
      writeFileSync(join(dir, "ui.html"), "<html></html>");
      const dataDir = channelDataPath(projectDir, "provider", "example", kind);
      mkdirSync(dataDir, { recursive: true });
      writeFileSync(join(dataDir, "notification-target.json"), JSON.stringify({ channelId: "example", targetId: kind,
        participantId: "user", updatedAt: kind === "app" ? "2026-10-08T02:00:00Z" : "2026-10-08T01:00:00Z" }));
    }
    const settingsPath = join(projectDir, ".pi", "settings.json");
    writeFileSync(settingsPath, JSON.stringify(settings));
    assert.ok(readPiTasksConfig(projectDir).channels.some(channel => channel.id === "example"));
    const draft = { title: "App reminder", mode: "reminder", channelTarget: "example", scheduleKind: "once", onceAt: "2030-01-01T00:00:00Z" };
    createPiTask(projectDir, draft);
    settings.apps.entries.provider.enabled = false;
    writeFileSync(settingsPath, JSON.stringify(settings));
    createPiTask(projectDir, { ...draft, title: "Plugin reminder" });
    const { tasks } = JSON.parse(readFileSync(join(extensionDataPath(projectDir, "pinory-tasks", "app"), "custom-tasks.json"), "utf8"));
    const appTarget = tasks.find((item: { title: string }) => item.title === "App reminder").channelNotificationTarget;
    const pluginTarget = tasks.find((item: { title: string }) => item.title === "Plugin reminder").channelNotificationTarget;
    assert.equal(appTarget.extensionKind, "app");
    assert.equal(appTarget.targetId, "app");
    assert.equal(pluginTarget.extensionKind, "plugin");
    assert.equal(pluginTarget.targetId, "plugin");
    assert.equal(appTarget.pluginId, "provider");
    assert.equal(pluginTarget.pluginId, "provider");
  } finally { rmSync(projectDir, { recursive: true, force: true }); }
});
