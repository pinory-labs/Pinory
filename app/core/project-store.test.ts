import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { deleteProjectData, normalizeRpcMessages, readSessionFileInfo } from "./project-store.ts";
import type { JsonValue } from "./types.ts";
import { appHomeDir } from "./paths.ts";

test("unknown project queries never fall back to another project's files or sessions", () => {
  const home = mkdtempSync(join(tmpdir(), "pinory-project-query-"));
  try {
    const script = `
      import assert from 'node:assert/strict';
      import { mkdirSync, writeFileSync } from 'node:fs';
      import { join } from 'node:path';
      import { listProjects, listProjectFiles, listSessions } from ${JSON.stringify(new URL('./project-store.ts', import.meta.url).href)};
      import { projectSessionDir } from ${JSON.stringify(new URL('./paths.ts', import.meta.url).href)};
      const [project] = listProjects();
      writeFileSync(join(project.path, 'business.txt'), 'project business');
      const directory = projectSessionDir(project.path); mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, 'fixture.jsonl'), JSON.stringify({type:'session',version:3,id:'fixture',cwd:project.path,timestamp:new Date().toISOString()}) + String.fromCharCode(10));
      assert.ok(listProjectFiles(project.id).some(file => file.name === 'business.txt'));
      assert.equal(listSessions(project.id).length, 1);
      for (const id of ['', 'deleted-or-unknown-project']) {
        assert.deepEqual(listProjectFiles(id), []);
        assert.deepEqual(listSessions(id), []);
      }
    `;
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      encoding: "utf8", timeout: 30_000, windowsHide: true, env: { ...process.env, PINORY_HOME: home }
    });
    assert.equal(child.status, 0, child.stderr);
  } finally { rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test("keeps Pi prompt and tool updates in raw context but out of chat projection", () => {
  const raw: JsonValue = {
    messages: [
      { role: "system", content: "", sections: { preamble: "internal instructions" }, toolsAdded: [{ name: "read" }] },
      { role: "user", content: "question" },
      { role: "system", content: "", sections: { preamble: null }, toolsRemoved: [{ name: "read" }] },
      { role: "system", content: "additional model instructions" },
      { role: "assistant", content: [{ type: "text", text: "answer" }] }
    ]
  };
  const snapshot = JSON.stringify(raw);
  const projected = normalizeRpcMessages(raw);

  assert.deepEqual(projected.map(message => message.role), ["user", "assistant"]);
  assert.deepEqual(projected.map(message => message.text), ["question", "answer"]);
  assert.equal(JSON.stringify(raw), snapshot);
});

test("preserves client message ids when projecting persisted messages", () => {
  const messages = normalizeRpcMessages({
    messages: [{
      role: "user",
      content: [{ type: "text", text: "adjust this part" }],
      timestamp: Date.now(),
      clientTurnId: "turn-1",
      clientMessageId: "message-1"
    }]
  });

  assert.equal(messages.length, 1);
  assert.equal(messages[0]?.clientTurnId, "turn-1");
  assert.equal(messages[0]?.clientMessageId, "message-1");
});

test("preserves only the safe Responses text phase for UI grouping", () => {
  const messages = normalizeRpcMessages({
    messages: [{
      role: "assistant",
      content: [
        { type: "text", text: "working", textSignature: JSON.stringify({ id: "opaque-1", phase: "commentary" }) },
        { type: "text", text: "done", textSignature: JSON.stringify({ id: "opaque-2", phase: "final_answer" }) }
      ]
    }]
  });

  assert.deepEqual(messages[0]?.blocks, [
    { type: "text", text: "working", phase: "commentary" },
    { type: "text", text: "done", phase: "final_answer" }
  ]);
  assert.doesNotMatch(JSON.stringify(messages[0]), /opaque-1|opaque-2/);
});

test("complete project deletion removes the project directory itself", () => {
  mkdirSync(appHomeDir, { recursive: true });
  const testRoot = mkdtempSync(join(appHomeDir, "pinory-project-delete-"));
  const projectDir = join(testRoot, "project");
  mkdirSync(join(projectDir, "nested"), { recursive: true });
  writeFileSync(join(projectDir, "nested", "data.txt"), "data");

  try {
    deleteProjectData(projectDir);
    assert.equal(existsSync(projectDir), false);
  } finally {
    rmSync(testRoot, { recursive: true, force: true });
  }
});

test("reads the latest session name when large messages exclude it from prefix and tail samples", () => {
  const testRoot = mkdtempSync(join(tmpdir(), "pinory-session-title-"));
  const sessionPath = join(testRoot, "session.jsonl");
  const records = [
    { type: "session", id: "session-1", cwd: testRoot },
    { type: "session_info", name: "old name" },
    { type: "message", message: { role: "assistant", content: [{ type: "text", text: "中".repeat(100 * 1024) }] } },
    { type: "session_info", name: "renamed session" },
    { type: "message", message: { role: "assistant", content: [{ type: "text", text: "b".repeat(96 * 1024) }] } }
  ];
  writeFileSync(sessionPath, `${records.map((record) => JSON.stringify(record)).join("\n")}\n`, "utf8");

  try {
    assert.equal(readSessionFileInfo(sessionPath).name, "renamed session");
  } finally {
    rmSync(testRoot, { recursive: true, force: true });
  }
});

test("missing project authority fails closed without rewriting on read", () => {
  const home = mkdtempSync(join(tmpdir(), "pinory-project-registry-read-policy-"));
  const projectDir = join(home, "fixture");
  try {
    const moduleUrl = pathToFileURL(join(process.cwd(), "app/core/project-store.ts")).href;
    const script = `
      const { join } = await import("node:path");
      const { readFileSync, writeFileSync } = await import("node:fs");
      const store = await import(${JSON.stringify(moduleUrl)});
      const projectDir = ${JSON.stringify(projectDir)};
      store.addProject(projectDir, "Fixture");
      const projectsFile = join(${JSON.stringify(home)}, "projects.json");
      const registry = JSON.parse(readFileSync(projectsFile, "utf8"));
      registry.schemaVersion = 4;
      const project = registry.projects.find(item => item.path === projectDir);
      delete project.executionMode;
      writeFileSync(projectsFile, JSON.stringify(registry));
      const settings = store.readProjectSecuritySettings(projectDir);
      const persisted = JSON.parse(readFileSync(projectsFile, "utf8"));
      const storedProject = persisted.projects.find(item => item.path === projectDir);
      console.log(JSON.stringify({ settings, schemaVersion: persisted.schemaVersion,
        hasDirectoryRestriction: Object.hasOwn(storedProject, "directoryRestriction"),
        hasExecutionProfile: Object.hasOwn(storedProject, "executionProfile") }));
    `;
    const child = spawnSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", script], {
      cwd: process.cwd(), encoding: "utf8", env: { ...process.env, PINORY_HOME: home }
    });
    assert.equal(child.status, 0, child.stderr);
    const result = JSON.parse(child.stdout.trim());
    assert.deepEqual(result.settings, { executionMode: "project-isolated" });
    assert.equal(result.schemaVersion, 4);
    assert.equal(result.hasDirectoryRestriction, false);
    assert.equal(result.hasExecutionProfile, false);
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
