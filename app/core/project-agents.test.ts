import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { addProject, deleteProject } from "./project-store.ts";
import { listSessions } from "./session-store.ts";
import { createProjectAgent, listProjectAgents, readProjectAgent, updateProjectAgent, archiveProjectAgent, defaultProjectAgentId, setDefaultProjectAgent, ensureProjectAgents, inProjectAgent, validateAgentPreferences, resolveProjectAgent } from "./project-agents.ts";
import { projectSessionDir } from "./paths.ts";
import { resolveSessionPath, cacheSessionPath } from "./session-reader.ts";
import { withProjectAgent } from "./agent-context.ts";
import { notifySessionRuntimeEvent, getSessionReplayEvents, clearSessionReplayEvents } from "./session-events.ts";
import { closeAgentStates, projectAgentState, indexAgentSession } from "./agent-state.ts";
import { reserveAppAgentSession, markAppAgentSessionInitialized, appAgentSessionInitialized } from "./extension-agent-sessions.ts";
import { writeProjectRuntimeSettings } from "./project-settings.ts";
import { controlPlane } from "./control-plane/index.ts";
import { BotRepository } from "./bots/repository.ts";
import { BotServiceError } from "./bots/failure.ts";

const roots: string[] = [], projects: string[] = [];
function fixture() { const root = mkdtempSync(join(tmpdir(), "pinory-agents-")); roots.push(root); const project = addProject(root); projects.push(project.id); writeProjectRuntimeSettings(root, { executionMode: "project-isolated", approvalMode: "trusted" }); return { root, project }; }
after(() => { closeAgentStates(); for (const id of projects) deleteProject(id, "keepData"); for (const root of roots) rmSync(root, { recursive: true, force: true }); });

test("registration is trusted, settings have one portable source, and archiving preserves histories", () => {
  const { root } = fixture(), [first] = listProjectAgents(root), second = createProjectAgent(root, "核对", "检查账目");
  assert.equal(first.description, "日常事务"); assert.deepEqual(second.model, { mode: "inherit" }); assert.deepEqual(second.extensions, { mode: "inherit" });
  updateProjectAgent(root, second.id, { model: { mode: "select", provider: "test", modelId: "model" }, extensions: { mode: "select", extensionIds: ["app:cashier", "skill:report"] }, instructions: "核对结果后报告" });
  const dir = join(root, ".pi", "agents", second.id);
  assert.equal(JSON.parse(readFileSync(join(dir, "agent.json"), "utf8")).model.modelId, "model"); assert.equal(readProjectAgent(root, second.id)!.instructions, "核对结果后报告");
  const fake = "fake-agent"; mkdirSync(join(root, ".pi", "agents", fake)); writeFileSync(join(root, ".pi", "agents", fake, "agent.json"), JSON.stringify({ name: "fake" }));
  assert.throws(() => resolveProjectAgent(root, fake), /不存在/);
  setDefaultProjectAgent(root, second.id); archiveProjectAgent(root, first.id); assert.equal(defaultProjectAgentId(root), second.id); assert.ok(existsSync(join(root, ".pi", "agents", first.id)));
  assert.throws(() => archiveProjectAgent(root, second.id), /另一位/); assert.throws(() => resolveProjectAgent(root, first.id), /删除/);
});

test("registration never relocates or rewrites old project data", () => {
  const { root, project } = fixture(), old = join(root, ".pi", "sessions"); mkdirSync(old, { recursive: true });
  const file = join(old, "old.jsonl"), content = '{"type":"session","id":"old"}\n';
  writeFileSync(file, content);
  ensureProjectAgents(root); ensureProjectAgents(root);
  assert.equal(readFileSync(file, "utf8"), content);
  assert.equal(existsSync(join(projectSessionDir(root, defaultProjectAgentId(root)), "old.jsonl")), false);
  assert.equal(controlPlane().agents.list(project.id).length, 1);
});

test("same session ID in different Agents never shares path, history, event replay or work index", async () => {
  const { root, project } = fixture(), first = defaultProjectAgentId(root), second = createProjectAgent(root, "乙", "另一项事务").id;
  for (const agentId of [first, second]) await inProjectAgent(root, agentId, async () => {
    const dir = projectSessionDir(root); mkdirSync(dir, { recursive: true }); const manager = SessionManager.create(root, dir, { id: "same-id" });
    manager.appendMessage({ role: "user", content: agentId, timestamp: Date.now() }); manager.appendMessage({ role: "assistant", content: [{ type: "text", text: "done" }], api: "openai-completions", provider: "test", model: "test", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop", timestamp: Date.now() });
    cacheSessionPath("same-id", manager.getSessionFile()!); notifySessionRuntimeEvent({ sessionId: "same-id", event: { type: "custom", text: agentId } });
    assert.equal((await listSessions(project.id))[0].agentId, agentId); assert.equal(await resolveSessionPath("same-id", root), manager.getSessionFile());
    const replay = getSessionReplayEvents("same-id"); assert.equal(replay.length, 1); assert.equal(replay[0].event.agentId, agentId); assert.equal(replay[0].event.text, agentId);
  });
  await inProjectAgent(root, first, async () => { clearSessionReplayEvents("same-id"); indexAgentSession(root, first, "same-id", "collaboration", "task"); });
  await inProjectAgent(root, second, async () => { assert.equal(getSessionReplayEvents("same-id").length, 1); assert.ok((await resolveSessionPath("same-id", root))!.includes(second)); });
});

test("default application business keys retain the first Agent after UI or default changes", () => {
  const { root } = fixture(), first = defaultProjectAgentId(root), other = createProjectAgent(root, "乙", "处理事务").id, owner = { projectDir: root, extensionKind: "app" as const, extensionId: "sample", installation: join(root, ".pi", "apps", "sample") };
  const binding = withProjectAgent({ projectDir: root, projectId: "", agentId: other }, () => reserveAppAgentSession(owner, "order-1")); assert.equal(binding.agentId, first);
  markAppAgentSessionInitialized(binding); assert.equal(appAgentSessionInitialized(binding), true);
  setDefaultProjectAgent(root, other); assert.equal(reserveAppAgentSession(owner, "order-1").sessionId, binding.sessionId); assert.equal(reserveAppAgentSession(owner, "order-2").agentId, other);
  assert.notEqual(reserveAppAgentSession({ ...owner, agentId: other }, "order-1").sessionId, binding.sessionId);
  archiveProjectAgent(root, first); assert.throws(() => reserveAppAgentSession(owner, "order-1"), /删除/);
});

test("an Agent that still owns a hosted Bot reports a typed removal conflict", () => {
  const { root, project } = fixture(), database = controlPlane().database;
  let botId: string | undefined;
  try {
    const bot = new BotRepository(database).create(project.id, defaultProjectAgentId(root), "owner", "Hosted", "", false);
    botId = bot.id;
    new BotRepository(database).bindProduct(bot, "published-product");
    assert.throws(() => archiveProjectAgent(root, bot.agent_id),
      error => error instanceof BotServiceError && error.status === 409);
  } finally {
    if (botId) {
      const id = botId;
      database.transaction(() => {
        database.sql.prepare("DELETE FROM bot_publications WHERE bot_id=?").run(id);
        database.sql.prepare("DELETE FROM bots WHERE id=?").run(id);
      });
    }
  }
});

test("malformed and symlinked Agent configuration cannot escape the project", () => {
  assert.throws(() => validateAgentPreferences({ name: "x", description: "", model: { mode: "inherit" }, extensions: { mode: "select", extensionIds: null } }), /扩展/);
  const { root } = fixture(), first = defaultProjectAgentId(root), file = join(root, ".pi", "agents", first, "AGENTS.md"), outside = join(root, "external.md"); writeFileSync(outside, "must not load");
  try { symlinkSync(outside, file); } catch (error) { if ((error as NodeJS.ErrnoException).code === "EPERM") return; throw error; }
  assert.throws(() => readProjectAgent(root, first), /链接/);
  assert.ok(projectAgentState(root).prepare("SELECT count(*) n FROM tasks").get());
});
