import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { deleteProjectData } from "./project-store.ts";
import { normalizeRpcMessages } from "./session-message-projection.ts";
import { readSessionFileInfo } from "./session-store.ts";
import type { JsonValue } from "./types.ts";
import { appHomeDir } from "./paths.ts";

test("unknown project queries never fall back to another project's files or sessions", () => {
  const home = mkdtempSync(join(tmpdir(), "pinory-project-query-"));
  try {
    const script = `
      import assert from 'node:assert/strict';
      import { mkdirSync, writeFileSync } from 'node:fs';
      import { join } from 'node:path';
      import { listProjects, listProjectFiles } from ${JSON.stringify(new URL('./project-store.ts', import.meta.url).href)};
      import { listSessions } from ${JSON.stringify(new URL('./session-store.ts', import.meta.url).href)};
      import { projectSessionDir } from ${JSON.stringify(new URL('./paths.ts', import.meta.url).href)};
      const [project] = listProjects();
      writeFileSync(join(project.path, 'business.txt'), 'project business');
      const { defaultProjectAgentId } = await import(${JSON.stringify(new URL("./project-agents.ts", import.meta.url).href)}); const directory = projectSessionDir(project.path, defaultProjectAgentId(project.path)); mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, 'fixture.jsonl'), JSON.stringify({type:'session',version:3,id:'fixture',cwd:project.path,timestamp:new Date().toISOString()}) + String.fromCharCode(10));
      assert.ok(listProjectFiles(project.id).some(file => file.name === 'business.txt'));
      assert.equal((await listSessions(project.id)).length, 1);
      for (const id of ['', 'deleted-or-unknown-project']) {
        assert.deepEqual(listProjectFiles(id), []);
        assert.deepEqual(await listSessions(id), []);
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

test("project IDs and assistant IDs survive directory and name changes", () => {
  const home = mkdtempSync(join(tmpdir(), "pinory-project-registry-"));
  try {
    const moduleUrl = pathToFileURL(join(process.cwd(), "app/core/project-store.ts")).href;
    const planeUrl = pathToFileURL(join(process.cwd(), "app/core/control-plane/index.ts")).href;
    const script = `
      const store = await import(${JSON.stringify(moduleUrl)});
      const {controlPlane} = await import(${JSON.stringify(planeUrl)});
      const first = store.addProject(${JSON.stringify(join(home, "fixture"))}, "Fixture");
      const plane = controlPlane(), before = plane.projects.find(first.id);
      const moved = plane.projects.update(first.id, {path:${JSON.stringify(join(home, "moved"))},name:"Moved"});
      console.log(JSON.stringify({before,moved,old:plane.projects.findByPath(before.path)}));
      plane.database.close();
    `;
    const child = spawnSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", script], {
      cwd: process.cwd(), encoding: "utf8", env: { ...process.env, PINORY_HOME: home }
    });
    assert.equal(child.status, 0, child.stderr);
    const result = JSON.parse(child.stdout.trim());
    assert.equal(result.before.id, result.moved.id);
    assert.equal(result.before.assistantId, result.moved.assistantId);
    assert.equal(result.moved.name, "Moved");
    assert.equal(result.old, undefined);
  } finally { rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test("new local installs start in host mode and isolate later projects only after runner verification", () => {
  const home = mkdtempSync(join(tmpdir(), "pinory-project-mode-"));
  try {
    const moduleUrl = pathToFileURL(join(process.cwd(), "app/core/project-store.ts")).href;
    const planeUrl = pathToFileURL(join(process.cwd(), "app/core/control-plane/index.ts")).href;
    const script = `
      import assert from 'node:assert/strict';
      const store = await import(${JSON.stringify(moduleUrl)});
      const { controlPlane } = await import(${JSON.stringify(planeUrl)});
      const first = store.listProjects()[0];
      assert.equal(first.executionMode, 'host-unrestricted');
      const second = store.addProject(${JSON.stringify(join(home, "second"))}, "Second", { isolationReady: false });
      assert.equal(second.executionMode, 'host-unrestricted');
      const third = store.addProject(${JSON.stringify(join(home, "third"))}, "Third", { isolationReady: true });
      assert.equal(third.executionMode, 'project-isolated');
      controlPlane().database.close();
    `;
    const child = spawnSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", script], {
      cwd: process.cwd(), encoding: "utf8", env: { ...process.env, PINORY_HOME: home }
    });
    assert.equal(child.status, 0, child.stderr);
  } finally { rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});
