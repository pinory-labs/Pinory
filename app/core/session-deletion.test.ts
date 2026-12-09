import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { archiveSessionFile } from "./session-deletion.ts";
import { projectSessionDir, projectSessionTrashDir } from "./paths.ts";
import { addProject, deleteProject } from "./project-store.ts";
import { archiveProjectAgent, createProjectAgent, defaultProjectAgentId, inProjectAgent } from "./project-agents.ts";
import { collaborationManager } from "./collaboration.ts";
import { closeAgentStates, indexAgentSession, projectAgentState, writeAgentTask } from "./agent-state.ts";
import { emptyCollaborationUsage } from "../shared/collaboration.ts";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { writeProjectRuntimeSettings } from "./project-settings.ts";

test("archiving a parent never rewrites a child transcript that may still be appending", async () => {
  const project = mkdtempSync(join(tmpdir(), "pinory-session-archive-"));
  const directory = projectSessionDir(project); mkdirSync(directory, { recursive: true });
  const parent = join(directory, "parent.jsonl"), child = join(directory, "child.jsonl");
  const header = { type: "session", version: 3, cwd: project, timestamp: new Date().toISOString() };
  writeFileSync(parent, JSON.stringify({ ...header, id: "parent" }) + "\n");
  const childBytes = JSON.stringify({ ...header, id: "child", parentSession: parent }) + "\r\n" +
    JSON.stringify({ type: "message", id: "message", message: { role: "user", content: "Keep this exact history" } }) + "\r\n";
  writeFileSync(child, childBytes);
  try {
    const archived = await archiveSessionFile("parent", parent);
    assert.equal(archived, join(projectSessionTrashDir(project), "parent.jsonl"));
    assert.equal(existsSync(parent), false);
    assert.equal(existsSync(archived), true);
    assert.equal(readFileSync(child, "utf8"), childBytes);
  } finally { rmSync(project, { recursive: true, force: true }); }
});

test("normal chat deletion cascades owned work records and transcripts but preserves business files and ordinary forks", () => verifyOwnedWorkDeletion(false));
test("a source chat can retire its work after the worker was archived without reactivating the worker", () => verifyOwnedWorkDeletion(true));

async function verifyOwnedWorkDeletion(archiveWorker: boolean) {
  const root = mkdtempSync(join(tmpdir(), "pinory-delete-owned-work-")), project = addProject(root);
  try {
    writeProjectRuntimeSettings(root, { executionMode: "host-unrestricted", approvalMode: "trusted" });
    const agentId = defaultProjectAgentId(root), worker = createProjectAgent(root, "核对", "检查文件");
    const parent = await inProjectAgent(root, agentId, () => SessionManager.create(root, projectSessionDir(root)));
    const parentFile = parent.getSessionFile()!, parentId = parent.getSessionId();
    // SessionManager writes lazily; ensure the same ordinary transcript used by the server exists.
    parent.appendMessage({ role: "user", content: "please check", timestamp: Date.now() });
    const fork = await inProjectAgent(root, agentId, () => join(projectSessionDir(root), "ordinary-fork.jsonl"));
    mkdirSync(join(fork, ".."), { recursive: true });
    const forkText = JSON.stringify({ type: "session", version: 3, id: "ordinary-fork", cwd: root, parentSession: parentFile }) + "\n";
    writeFileSync(fork, forkText); const business = join(root, "result.txt"); writeFileSync(business, "keep");
    const task = await collaborationManager.create({ projectId: project.id, agentId, sessionId: parentId, source: { kind: "agent", id: "project-agent" } }, { agents: [{ agentId: worker.id }] }, "delegate", "check");
    const work = await inProjectAgent(root, worker.id, () => {
      const session = SessionManager.create(root, projectSessionDir(root)); session.appendCustomEntry("pinory.collaboration", { taskId: task.id });
      session.appendMessage({ role: "assistant", content: [{ type: "text", text: "done" }], api: "openai-completions", provider: "fixture", model: "fixture", stopReason: "stop", timestamp: Date.now(), usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
      return { id: session.getSessionId(), file: session.getSessionFile()! };
    });
    task.status = "completed"; task.branches.push({ id: "branch", key: "check", agentId: worker.id, agentName: worker.name, sessionId: work.id, instruction: "check", dependsOn: [], fingerprint: "fixture", status: "completed", usage: emptyCollaborationUsage(), updatedAt: Date.now() });
    const db = projectAgentState(root); writeAgentTask(db, task); indexAgentSession(root, worker.id, work.id, "collaboration", task.id);
    db.prepare("INSERT INTO artifacts VALUES (?,?,?)").run(task.id, "branch", "done");
    if (archiveWorker) archiveProjectAgent(root, worker.id);
    await inProjectAgent(root, agentId, () => archiveSessionFile(parentId, parentFile));
    assert.equal(existsSync(parentFile), false); assert.equal(existsSync(work.file), false);
    assert.ok(existsSync(join(projectSessionTrashDir(root, worker.id), basename(work.file))));
    if (archiveWorker) assert.throws(() => inProjectAgent(root, worker.id, () => {}), /已删除/);
    assert.equal(readFileSync(fork, "utf8"), forkText); assert.equal(readFileSync(business, "utf8"), "keep");
    assert.equal(db.prepare("SELECT count(*) n FROM tasks WHERE id=?").get(task.id)!.n, 0);
    assert.equal(db.prepare("SELECT count(*) n FROM artifacts WHERE task_id=?").get(task.id)!.n, 0);
    assert.equal(db.prepare("SELECT count(*) n FROM session_index WHERE owner=?").get(task.id)!.n, 0);
  } finally { closeAgentStates(); await deleteProject(project.id, "keepData"); rmSync(root, { recursive: true, force: true }); }
}
