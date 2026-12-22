import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Worker } from "node:worker_threads";
import type { BotMaintenanceResult } from "./maintenance.ts";
import { openControlPlane } from "../control-plane/index.ts";
import { BotPoolRetirement } from "./pool-retirement.ts";
import { BotRepository, type BotVersion } from "./repository.ts";
import { sendBotWorkspace } from "./workspace-export.ts";
import { fromBufferPromise } from "yauzl";
import { collectRetiredBotRecords } from "./retired-records.ts";
import { reconcileBotUsage } from "./settlement.ts";
import { BotRunFailure } from "./failure.ts";
import { BotRunChanges } from "./run-changes.ts";
import { managedBotDrain, removeManagedBots } from "./host-release.ts";

test("host release drains only managed Bots and leaves the project and local owner's Bot intact", () => {
  const plane = openControlPlane(":memory:");
  try {
    const project = plane.projects.create({ id: "release-project", name: "Release", summary: "", path: "unused" });
    const agent = plane.agents.create(project.id), repo = new BotRepository(plane.database);
    const owner = plane.identity.ownerId, managed = "managed-account";
    const version: BotVersion = {name:"Bot",description:"",instructions:"Reply",model:{provider:"example",id:"model",connectionHash:"test"}};
    for (const user of [owner, managed]) {
      const bot = repo.create(project.id,agent.id,user,"Bot","",true);
      repo.enqueue(repo.owned(project.id,bot.id,user)!,user,randomUUID(),{text:"Hello"},version,{perCaller:4,perBot:2,host:8});
    }
    const sql = plane.database.sql;
    assert.deepEqual(managedBotDrain(sql,owner),{pending:1,until:0});
    const botId = repo.list(project.id,managed)[0]!.id;
    const group = sql.prepare(`INSERT INTO bot_retained_groups(kind,id,bot_id,caller_id,conversation_id,revision,expires_at,bytes,workspace_tree)
      VALUES('workspace',?,?,'caller','conversation','revision',?,1,?)`);
    group.run('runtime-files',botId,3000,'runtime');
    assert.deepEqual(managedBotDrain(sql,owner,1000),{pending:1,until:0});
    group.run('exportable-files',botId,2000,'work');
    assert.deepEqual(managedBotDrain(sql,owner,1000),{pending:1,until:2000});
    assert.deepEqual(managedBotDrain(sql,owner,2000),{pending:1,until:0});
    plane.database.transaction(() => removeManagedBots(sql,owner));
    assert.deepEqual(managedBotDrain(sql,owner),{pending:0,until:0});
    assert.equal(repo.list(project.id,owner).length,1);
    assert.equal(repo.list(project.id,managed).length,0);
    assert.equal(sql.prepare("SELECT count(*) AS n FROM bot_runs").get()?.n,1);
    assert.ok(sql.prepare("SELECT 1 FROM projects WHERE id=?").get(project.id));
  } finally { plane.database.close(); }
});

test("only the last Bot retires a pool, after draining and across cleanup retries", async t => {
  const plane = openControlPlane(":memory:");
  const db = plane.database.sql;
  const project = plane.projects.create({ id: "pool", name: "Pool", summary: "", path: "pool" });
  const agent = plane.agents.create(project.id);
  const repo = new BotRepository(plane.database), owner = plane.identity.ownerId;
  const add = (user: string) => repo.create(project.id, agent.id, user, "Test", "", true);
  const count = () => db.prepare("SELECT COUNT(*) AS n FROM bot_pool_retirements").get()!.n;
  const removed: string[] = [];
  const pools = new BotPoolRetirement(() => db, async path => { removed.push(path); });
  t.after(async () => { await pools.stop(); plane.database.close(); });
  const first = add(owner);
  add("managed");
  repo.removePrivate(repo.owned(project.id, first.id, owner)!);
  assert.equal(count(), 0);
  const release = await pools.acquire(project.id);
  removeManagedBots(db, owner);
  assert.equal(count(), 1);
  await pools.request();
  assert.deepEqual(removed, []);
  const second = add(owner);
  assert.equal(count(), 0);
  release();
  await pools.request();
  assert.deepEqual(removed, []);
  const finish = await pools.acquire(project.id);
  repo.removePrivate(repo.owned(project.id, second.id, owner)!);
  await pools.request();
  assert.deepEqual(removed, []);
  finish();
  await pools.request();
  assert.deepEqual(removed, [project.path]);
  assert.equal(count(), 0);
  add("managed");
  removeManagedBots(db, owner);
  const offline = new BotPoolRetirement(() => db, async () => { throw new Error("offline"); });
  t.mock.method(console, "warn", () => {});
  await offline.request();
  await offline.stop();
  assert.equal(count(), 1);
  await pools.request();
  assert.deepEqual(removed, [project.path, project.path]);
  assert.equal(count(), 0);
});

test("private Bot queue pins each accepted version and keeps results scoped to the caller", () => {
  const plane = openControlPlane(":memory:");
  try {
    const project = plane.projects.create({ id: "test-project", name: "Test", summary: "", path: "unused" });
    const agent = plane.agents.create(project.id);
    const repo = new BotRepository(plane.database), owner = plane.identity.ownerId;
    const bot = repo.create(project.id, agent.id, owner, "Test Bot", "Verify scheduling", true);
    assert.equal(repo.create(project.id, agent.id, owner, "irrelevant", "", false).id, bot.id);
    assert.equal(repo.owned(project.id, bot.id, "different-caller"), undefined);
    const definition = repo.owned(project.id, bot.id, owner)!;
    const version: BotVersion = { name: "Test Bot", description: "", instructions: "old instructions",
      model: { provider: "example", id: "model", connectionHash: "test" } };
    const request = randomUUID(), input = { text: "this message" };
    const limits = { perCaller: 4, perBot: 2, host: 8 };
    const run = repo.enqueue(definition, owner, request, input, version, limits);
    assert.equal(repo.replay(definition, owner, request, input)?.id, run.id);
    assert.throws(() => repo.replay(definition, owner, request, { text: "different request" }), /用于不同的输入/);
    repo.enqueue(definition, owner, randomUUID(), input, { ...version, instructions: "new instructions" }, limits);
    assert.throws(() => repo.enqueue(definition, owner, randomUUID(), input, version, limits), /队列已满/);

    const old = repo.take(Date.now() + 10_000)!;
    assert.equal(old.id, run.id);
    assert.equal(old.version.instructions, "old instructions");
    assert.equal(repo.cancel(definition, "different-caller", old.id), false);
    repo.complete(old.id, { text: "old result", files: [{ name: "sample.bin", content: Buffer.from([0, 255]) }] });
    assert.equal(repo.runs(definition, owner)[0]?.text, "old result");
    assert.deepEqual(repo.runs(definition, "different-caller"), []);
    assert.deepEqual(Buffer.from(repo.download(definition, owner, old.id, 0)!.content), Buffer.from([0, 255]));
    assert.equal(repo.download(definition, "different-caller", old.id, 0), undefined);
    const next = repo.take(Date.now() - 1)!;
    assert.equal(next.version.instructions, "new instructions");
    assert.equal(repo.take(Date.now() + 10_000), undefined);
    repo.complete(next.id, { text: "late result", files: [] });
    assert.equal(repo.runs(definition, owner).find(item => item.id === next.id)?.status, "failed");
    plane.projects.remove(project.id);
    assert.deepEqual(repo.list(project.id, owner), []);
  } finally {
    plane.database.close();
  }
});

test("waiting for Bot progress wakes after committed changes and releases disconnected observers", async () => {
  const plane = openControlPlane(":memory:");
  try {
    const changes = new BotRunChanges(25, 1);
    const repo = new BotRepository(plane.database, undefined, id => changes.notify(id));
    const project = plane.projects.create({ id: "progress", name: "Progress", summary: "", path: "unused" });
    const owner = plane.identity.ownerId;
    const bot = repo.create(project.id, plane.agents.create(project.id).id, owner, "Progress", "", true);
    const run = repo.enqueue(bot, owner, randomUUID(), { text: "test" }, {
      name: "Progress", description: "", instructions: "", model: { provider: "fixture", id: "model", connectionHash: "test" },
    });
    let reads = 0;
    const read = () => { reads++; return { run: repo.run(bot, owner, run.id)! }; };
    const dispatch = changes.status(run.id, read, "queued");
    assert.equal(reads, 1, "unchanged status does not poll the database");
    assert.equal((await changes.status(run.id, read, "queued")).watching, undefined, "excess watchers degrade to an immediate read");
    repo.take(Date.now() + 10_000);
    assert.deepEqual(await dispatch, { ...read(), watching: true });
    assert.equal(read().run.status, "running");

    const disconnect = new AbortController();
    const abandoned = changes.status(run.id, read, "running", disconnect.signal);
    disconnect.abort();
    await assert.rejects(abandoned, { name: "AbortError" });
    repo.markUsage(run.id);
    const reply = changes.status(run.id, read, "running");
    repo.complete(run.id, { text: "done", files: [] });
    assert.equal((await reply).run.text, "done");
    const unchanged = await changes.status(run.id, read, "settling");
    assert.equal(unchanged.watching, true);
    assert.equal(unchanged.run.settling, true);
    const settled = changes.status(run.id, read, "settling");
    repo.finishUsage(run.id, "0");
    assert.equal((await settled).run.settling, undefined);
  } finally {
    plane.database.close();
  }
});

test("popular Bot traffic leaves admission and dispatch capacity for other bots and callers", () => {
  const plane = openControlPlane(":memory:");
  try {
    const { sql } = plane.database;
    const project = plane.projects.create({ id: "busy", name: "Busy", summary: "", path: "unused" });
    const repo = new BotRepository(plane.database), owner = plane.identity.ownerId;
    const popular = repo.create(project.id, plane.agents.create(project.id).id, owner, "Popular", "", true);
    const quiet = repo.create(project.id, plane.agents.create(project.id).id, owner, "Quiet", "", true);
    const connection = { issuer: "https://accounts.test", hostId: "host", clientId: "client" };
    sql.prepare("INSERT INTO platform_host_connection VALUES ('host',?,'fixture')").run(JSON.stringify(connection));
    repo.hostPolicy.receive(connection, { retentionDays: 7, fileStorageMiB: 256, maxConcurrentRuns: 1 });
    const version: BotVersion = { name: "Fixture", description: "", instructions: "",
      model: { provider: "example", id: "model", connectionHash: "test" } };
    const attachment = { name: "request.bin", content: Buffer.alloc(64 * 1024) };
    const input = { text: "Please run", attachments: [attachment] };
    const submit = (bot: typeof popular, caller: string, requestId = randomUUID()) =>
      repo.enqueue(bot, caller, requestId, input, version, undefined, { product: "shared", accountSubject: caller, maximum: 1 });
    const groups = () => sql.prepare("SELECT count(*) AS n FROM bot_run_file_groups WHERE direction='input'").get()!.n;
    const requestId = randomUUID();
    const first = submit(popular, "regular", requestId);
    for (let i = 0; i < 31; i++) assert.equal(submit(popular, "regular").status, "queued");
    assert.throws(() => submit(popular, "regular"), { status: 429, message: /太多消息在等待/ });
    assert.equal(repo.take(Date.now() + 10_000)?.id, first.id);
    const waiting = submit(popular, "regular");
    assert.equal(waiting.status, "queued", "running work does not consume a waiting slot");
    for (let i = 0; i < 224; i++) submit(popular, `customer-${i}`);
    for (let i = 0; i < 80; i++)
      assert.throws(() => submit(popular, `overflow-${i}`), { status: 429, message: /此 Bot 任务队列已满/ });
    assert.equal(groups(), 257, "rejected calls do not write attachments");
    assert.equal(submit(popular, "regular", requestId).id, first.id, "a retry of an accepted request survives a full queue");
    const other = submit(quiet, "other");
    const next = repo.take(Date.now() + 10_000, { bot: popular.id, caller: "regular" });
    assert.equal(next?.id, other.id, "the quiet Bot can use the next slot despite the backlog");
    const third = repo.take(Date.now() + 10_000, { bot: quiet.id, caller: "other" });
    assert.equal(third?.caller, "customer-0", "a caller already running does not get a second slot ahead of other callers");
    assert.ok(third);
    assert.equal(repo.cancel(popular, "different-caller", waiting.id), false);
    assert.equal(repo.cancel(popular, "regular", waiting.id), true);
    assert.equal(repo.run(popular, "regular", waiting.id)?.status, "cancelled");
    assert.equal(groups(), 257, "cancellation releases the queued input allocation");
    const recycled = submit(popular, "new-customer");
    assert.equal(recycled.status, "queued", "cancellation allows a new caller to be admitted");
    repo.complete(other.id, { text: "done", files: [] });
    repo.complete(first.id, { text: "done", files: [] });
    const another = submit(quiet, "other");
    assert.equal(repo.take(Date.now() + 10_000, { bot: popular.id, caller: "customer-0" })?.id, another.id,
      "the other Bot can get the next slot when both have no task running");
  } finally { plane.database.close(); }
});

test("Bot history survives runtime cleanup and supplies the next turn's context", () => {
  const plane = openControlPlane(":memory:");
  try {
    const project = plane.projects.create({ id: "archive-test", name: "Archive", summary: "", path: "unused" });
    const repo = new BotRepository(plane.database), owner = plane.identity.ownerId;
    const bot = repo.create(project.id, plane.agents.create(project.id).id, owner, "Test", "", true);
    const version: BotVersion = { name: "Test", description: "", instructions: "",
      model: { provider: "example", id: "first", connectionHash: "test" } };
    const conversation = randomUUID(), request = randomUUID(), limits = { perCaller: 1, perBot: 1, host: 1 };
    const first = repo.enqueue(bot, owner, request, { text: "Original question", conversationId: conversation }, version, limits);
    repo.take(Date.now() + 40_000);
    repo.complete(first.id, { text: "Original answer", files: [] });
    collectRetiredBotRecords(plane.database.sql, Date.now() + 1);
    assert.equal(plane.database.sql.prepare("SELECT id FROM bot_runs").get(), undefined);
    assert.equal(repo.conversation(bot, owner, conversation).runs[0]?.text, "Original answer");
    assert.equal(repo.renameConversation(bot, owner, conversation, "My title"), true);
    assert.equal(repo.sessions(bot, owner).sessions[0]?.title, "My title");
    assert.equal(repo.replay(bot, owner, request, { text: "Original question", conversationId: conversation })?.id, first.id);
    const second = repo.enqueue(bot, owner, randomUUID(), { text: "Continue", conversationId: conversation }, version, limits);
    const claimed = repo.take(Date.now() + 40_000);
    assert.equal(claimed?.input.history?.turns[0]?.assistant, "Original answer");
    assert.equal(claimed?.id, second.id);
    repo.deleteConversations(bot, owner, conversation);
    assert.deepEqual(repo.conversation(bot, owner, conversation).runs, []);
    assert.deepEqual(repo.sessions(bot, owner).sessions, []);
  } finally { plane.database.close(); }
});

test("a failed settlement attempt backs off without blocking the next receipt", async () => {
  const plane = openControlPlane(":memory:");
  try {
    const project = plane.projects.create({ id: "settlement-test", name: "Ledger", summary: "", path: "unused" });
    const repo = new BotRepository(plane.database), owner = plane.identity.ownerId;
    const bot = repo.create(project.id, plane.agents.create(project.id).id, owner, "Test", "", true);
    const version: BotVersion = { name: "Test", description: "", instructions: "",
      model: { provider: "example", id: "first", connectionHash: "test" } };
    const limits = { perCaller: 1, perBot: 1, host: 1 };
    const start = () => {
      const run = repo.enqueue(bot, owner, randomUUID(), { text: "Question" }, version, limits);
      repo.take(Date.now() + 40_000);
      repo.markUsage(run.id);
      repo.complete(run.id, { text: "Reply", files: [] });
      return run.id;
    };
    const unconfirmed = start(), good = start();
    await reconcileBotUsage(repo, { finish: async id => {
      if (id === unconfirmed) throw new Error("Account temporarily unavailable");
      return { state: "settled", charged: "3" };
    } });
    assert.equal(repo.run(bot, owner, good)?.chargedUnits, "3");
    assert.equal(repo.pendingUsage(Date.now(), 4).length, 0);
    assert.equal(repo.pendingUsage(Date.now() + 60_000, 4)[0]?.id, unconfirmed);
  } finally { plane.database.close(); }
});

test("Bot queue exposes only ready work and persisted lease deadlines for event-driven wakeups", () => {
  const plane = openControlPlane(":memory:");
  try {
    const project = plane.projects.create({ id: "wake", name: "Wake schedule", summary: "", path: "unused" });
    const repo = new BotRepository(plane.database), owner = plane.identity.ownerId;
    const bot = repo.create(project.id, plane.agents.create(project.id).id, owner, "Wake", "", false);
    assert.equal(repo.nextWakeAt(), undefined);

    const version: BotVersion = { name: "Wake", description: "", instructions: "",
      model: { provider: "example", id: "model", connectionHash: "wake-test" } };
    const now = Date.now();
    repo.enqueue(bot, owner, randomUUID(), { text: "run" }, version, { perCaller: 4, perBot: 2, host: 8 });
    assert.ok((repo.nextWakeAt() ?? Infinity) <= Date.now(), "ready work should wake immediately");
    assert.equal(repo.nextWakeAt(false), undefined, "a full worker pool waits for completion instead of spinning");
    const run = repo.take(now + 60_000);
    assert.ok(run);
    assert.equal(repo.nextWakeAt(), now + 60_000);
    assert.equal(repo.nextWakeAt(false), undefined, "a full worker pool does not schedule lease polling");

    const retryAt = now + 120_000;
    assert.equal(repo.deferBeforeUsage(run.id, retryAt), true);
    assert.equal(repo.nextWakeAt(), retryAt);
  } finally { plane.database.close(); }
});

test("legacy Bot versions retain their immutable reference snapshot without an author upload draft", () => {
  const plane = openControlPlane(":memory:");
  try {
    const project = plane.projects.create({ id: "templates", name: "Templates", summary: "", path: "templates" });
    const owner = plane.identity.ownerId;
    const repo = new BotRepository(plane.database);
    const bot = repo.create(project.id, plane.agents.create(project.id).id, owner, "Report", "", true);
    const definition = repo.owned(project.id, bot.id, owner)!;
    assert.equal(plane.database.sql.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='bot_reference_drafts'").get(), undefined);
    const content = Buffer.from('{"first":true}');
    const refs = [{ name: "rules.json", size: content.byteLength, digest: createHash("sha256").update(content).digest("hex") }];
    plane.database.botFiles.transaction(() => {
      const key = plane.database.botFiles.write("reference", [{ name: "data", content }]);
      plane.database.sql.prepare("INSERT INTO bot_reference_files VALUES(?,?,?,?)")
        .run(bot.id, refs[0]!.digest, content.length, key);
    });
    const version: BotVersion = { name: "Report", description: "", instructions: "",
      model: { provider: "example", id: "model", connectionHash: "test" }, references: refs };
    repo.enqueue(definition, owner, randomUUID(), { text: "make a report" }, version, { perCaller: 1, perBot: 1, host: 1 });
    const pending = repo.take(Date.now() + 10_000)!;
    assert.equal(Buffer.from(repo.legacyReferences.load(bot.id, pending.version.references!)[0]!.content).toString(), '{"first":true}');
    assert.throws(() => repo.legacyReferences.load("another-bot", refs), /不完整/);
  } finally { plane.database.close(); }
});

test("a scheduled job waiting for a receipt keeps its ID without blocking another job", () => {
  const plane = openControlPlane(":memory:");
  try {
    const project = plane.projects.create({ id: "scheduled", name: "Scheduled", summary: "", path: "unused" });
    const owner = plane.identity.ownerId, repo = new BotRepository(plane.database);
    const bot = repo.create(project.id, plane.agents.create(project.id).id, owner, "Bot", "", true);
    const version: BotVersion = { name: "Bot", description: "", instructions: "",
      model: { provider: "example", id: "model", connectionHash: "test" } };
    const id = randomUUID(), limits = { perCaller: 2, perBot: 2, host: 2 };
    const scheduled = repo.enqueue(bot, owner, id, { text: "scheduled" }, version, limits,
      { product: "hosted", accountSubject: owner, maximum: 1, trustedRunId: id, dueAt: Date.now() });
    assert.equal(repo.take(Date.now() + 100_000)?.id, id);
    assert.equal(repo.deferBeforeUsage(id, Date.now() + 15_000), true);
    assert.equal(repo.replay(bot, owner, id, { text: "scheduled" }, 1)?.id, scheduled.id);
    const manual = repo.enqueue(bot, owner, randomUUID(), { text: "manual" }, version, limits);
    assert.equal(repo.take(Date.now() + 100_000)?.id, manual.id);
    assert.equal(repo.take(Date.now() + 100_000), undefined);
    plane.database.sql.prepare("UPDATE bot_runs SET lease_until=? WHERE id=?").run(Date.now() - 1, id);
    assert.equal(repo.take(Date.now() + 100_000)?.id, id);
    assert.equal(repo.markUsage(id), true);
    assert.equal(repo.deferBeforeUsage(id, Date.now() + 15_000), false);
  } finally { plane.database.close(); }
});

test("Bot conversation paging never mixes different callers, sessions, or standalone runs", () => {
  const plane = openControlPlane(":memory:");
  try {
    const project = plane.projects.create({ id: "paging", name: "Paging", summary: "", path: "paging" });
    const repo = new BotRepository(plane.database), owner = plane.identity.ownerId, sharedSession = randomUUID();
    const bot = repo.create(project.id, plane.agents.create(project.id).id, owner, "Chat", "", true);
    const version: BotVersion = { name: "Chat", description: "", instructions: "",
      model: { provider: "example", id: "model", connectionHash: "test" } };
    const save = (text: string, conversationId?: string, caller = owner) => {
      const run = repo.enqueue(bot, caller, randomUUID(), { text, conversationId }, version, { perCaller: 2, perBot: 2, host: 2 },
        caller !== owner ? { product: "shared", accountSubject: caller, maximum: 1000, sealedReceipt: "fixture" } : undefined);
      const work = repo.take(Date.now() + 30_000);
      assert.equal(work?.id, run.id);
      repo.complete(run.id, { text: "Answer", files: [] });
      return { id: run.id, cacheKey: work?.input.cacheSessionId };
    };
    const first = save("First question", sharedSession);
    assert.match(first.cacheKey ?? "", /^[a-f0-9]{64}$/);
    for (let i = 0; i < 51; i++) assert.equal(save(`Follow-up ${i}`, sharedSession).cacheKey, first.cacheKey);
    for (let i = 0; i < 50; i++) save(`Other session ${i}`, randomUUID());
    assert.equal(save("Not a chat").cacheKey, undefined);
    const foreignRun = save("Private to another caller", sharedSession, "guest");
    assert.notEqual(foreignRun.cacheKey, first.cacheKey);
    const directory = repo.sessions(bot, owner);
    assert.equal(directory.sessions.length, 50);
    assert.ok(directory.before);
    assert.deepEqual(repo.sessions(bot, owner, directory.before).sessions.map(item => item.title), ["First question"]);
    assert.deepEqual(repo.sessions(bot, owner, undefined, "FIRST question").sessions.map(item => item.title), ["First question"]);
    assert.deepEqual(repo.sessions(bot, owner, undefined, "Private to another caller").sessions, []);
    const latest = repo.conversation(bot, owner, sharedSession);
    assert.equal(latest.runs.length, 50);
    assert.ok(latest.before);
    assert.deepEqual(repo.conversation(bot, owner, sharedSession, latest.before).runs.map(run => run.message),
      ["First question", "Follow-up 0"]);
    assert.equal(repo.conversation(bot, owner, sharedSession, foreignRun.id).runs.length, 0);
    assert.deepEqual(repo.conversation(bot, "guest", sharedSession).runs.map(run => run.message), ["Private to another caller"]);
  } finally { plane.database.close(); }
});

test("a file-only Bot reply stays in the conversation without replaying the files", () => {
  const plane = openControlPlane(":memory:");
  try {
    const project = plane.projects.create({ id: "file-reply", name: "File reply", summary: "", path: "file-reply" });
    const repo = new BotRepository(plane.database), owner = plane.identity.ownerId, conversationId = randomUUID();
    const bot = repo.create(project.id, plane.agents.create(project.id).id, owner, "Report", "", true);
    const version: BotVersion = { name: "Report", description: "", instructions: "",
      model: { provider: "example", id: "model", connectionHash: "test" } };
    const limits = { perCaller: 1, perBot: 1, host: 1 };
    const text = "Build a report from this inventory";
    const run = repo.enqueue(bot, owner, randomUUID(), { text, conversationId,
      attachments: [{ name: "stock.csv", content: Buffer.from("unreplayed input") }] }, version, limits);
    const first = repo.take(Date.now() + 30_000)!;
    assert.equal(first.id, run.id);
    repo.complete(first.id, { text: "", files: [{ name: "report.bin", content: Buffer.from("unreplayed result") }] });

    repo.enqueue(bot, owner, randomUUID(), { text: "What did you just do?", conversationId }, version, limits);
    const next = repo.take(Date.now() + 30_000)!.input;
    assert.deepEqual(next.history?.turns.map(({ user, assistant }) => ({ user, assistant })), [{ user: text, assistant: "已生成文件。" }]);
    assert.doesNotMatch(JSON.stringify(next.history), /unreplayed input|unreplayed result/);
    assert.deepEqual(next.attachments, []);
    assert.equal(next.cacheSessionId, first.input.cacheSessionId);
  } finally { plane.database.close(); }
});

test("Bot context enforces its conversation quota and never reads an expired attachment", () => {
  const plane = openControlPlane(":memory:");
  try {
    const sql = plane.database.sql;
    const project = plane.projects.create({ id: "bounded", name: "Bounded", summary: "", path: "bounded" });
    const repo = new BotRepository(plane.database), owner = plane.identity.ownerId, conversationId = randomUUID();
    const bot = repo.create(project.id, plane.agents.create(project.id).id, owner, "Bounded", "", true);
    const version: BotVersion = { name: "Bounded", description: "", instructions: "",
      model: { provider: "example", id: "model", connectionHash: "test", imageInput: true } };
    const submit = (text: string) => repo.enqueue(bot, owner, randomUUID(), { text, conversationId,
      attachments: [{ name: "example.png", content: Buffer.of(1) }] }, version, { perCaller: 1, perBot: 1, host: 1 });
    const save = (text: string) => {
      const run = submit(text);
      assert.equal(repo.take(Date.now() + 30_000)?.id, run.id);
      repo.complete(run.id, { text: "Done", files: [], checkpoint: { through: 0,
        attachments: [{ type: "image", mimeType: "image/png", data: "A".repeat(5 * 1024 * 1024) }] } });
      return run.id;
    };
    const first = save("First"), second = save("Second");
    const saved = sql.prepare("SELECT 1 FROM bot_retained_groups WHERE kind='history' AND id=?");
    assert.ok(saved.get(first));
    assert.equal(saved.get(second), undefined, "publishing a valid reply does not push storage over the cap");
    sql.prepare("UPDATE bot_retained_groups SET expires_at=0 WHERE kind='history' AND id=?").run(first);
    submit("Third");
    const prior = repo.take(Date.now() + 30_000)?.input.history?.turns;
    assert.equal(prior?.length, 2);
    assert.ok(prior.every(turn => turn.attachments.every(block => block.type !== "image")));
    assert.ok(saved.get(first), "expired data is ignored before the background worker reclaims it");
    repo.deleteConversations(bot, owner, conversationId);
    assert.equal(saved.get(first), undefined);
  } finally { plane.database.close(); }
});

test("Bot output worker only releases expired bytes in bounded batches", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-bot-expiry-"));
  const file = join(root, "control.sqlite"), plane = openControlPlane(file);
  const cleanup = (recordCutoff?: number) => new Promise<BotMaintenanceResult>((resolve, reject) => {
    const worker = new Worker(new URL("./maintenance-worker.ts", import.meta.url), {
      workerData: { databaseFile: file, recordCutoff }, execArgv: ["--experimental-strip-types"],
    });
    let result: BotMaintenanceResult;
    worker.once("message", value => { result = value; });
    worker.once("error", reject);
    worker.once("exit", code => code === 0 ? resolve(result) : reject(new Error(`Cleanup worker exited with code ${code}`)));
  });
  try {
    const project = plane.projects.create({ id: "expiry", name: "Expiry", summary: "", path: "expiry" });
    const db = plane.database.sql, repo = new BotRepository(plane.database), owner = plane.identity.ownerId;
    const bot = repo.create(project.id, plane.agents.create(project.id).id, owner, "Expiry", "", true);
    const version: BotVersion = { name: "Expiry", description: "", instructions: "",
      model: { provider: "example", id: "model", connectionHash: "test" } };
    const save = (bytes: number, expiresAt?: number) => {
      const run = repo.enqueue(bot, owner, randomUUID(), { text: "Hello", conversationId: randomUUID(),
        attachments: [{ name: "input.bin", content: Buffer.of(0, 255) }] }, version, { perCaller: 1, perBot: 1, host: 1 });
      assert.equal(repo.take(Date.now() + 30_000)?.id, run.id);
      repo.complete(run.id, { text: "Done", files: [{ name: "output.bin", content: Buffer.alloc(bytes) }],
        checkpoint: { through: 0, attachments: [{ type: "text", text: "small model context" }] } });
      if (expiresAt !== undefined) {
        db.prepare("UPDATE bot_runs SET outputs_expire_at=? WHERE id=?").run(expiresAt, run.id);
        db.prepare("UPDATE bot_retained_groups SET expires_at=? WHERE kind='history' AND id=?").run(expiresAt, run.id);
      }
      return run;
    };
    const now = Date.now(), live = save(3), expired = Array.from({ length: 5 }, (_, i) => save(2, now - 500 + i));
    const usage = () => db.prepare("SELECT bytes FROM bot_file_usage WHERE singleton=1").get()?.bytes;
    const contexts = () => Number(db.prepare("SELECT count(*) AS count FROM bot_retained_groups WHERE kind='history'").get()?.count);
    const contextBytes = Number(db.prepare("SELECT bytes FROM bot_retained_groups WHERE kind='history' AND id=?").get(live.id)?.bytes);
    assert.equal(usage(), 13 + 6 * contextBytes);
    assert.equal(contexts(), 6);
    assert.equal(repo.download(bot, owner, expired[0]!.id, 0), undefined, "cannot read an expired file even before cleanup");
    const query = db.prepare(`EXPLAIN QUERY PLAN SELECT id FROM bot_runs WHERE outputs_pending=1 AND outputs_expire_at<=?
      ORDER BY outputs_expire_at,id LIMIT ?`).all(now, 4);
    assert.match(query.map(row => row.detail).join(" "), /SEARCH.*bot_runs_pending_outputs.*outputs_expire_at</);
    const { nextExpiry: nextDue } = await cleanup();
    assert.ok(nextDue !== null && nextDue <= now);
    assert.equal(usage(), 5 + 2 * contextBytes);
    assert.equal(contexts(), 2);
    const botUsage = () => db.prepare("SELECT retained_bytes FROM bots WHERE id=?").get(bot.id)?.retained_bytes;
    assert.equal(botUsage(), 2 * contextBytes);
    const { nextExpiry: nextLive } = await cleanup();
    assert.ok(nextLive !== null && nextLive > now);
    assert.equal(usage(), 3 + contextBytes);
    assert.equal(contexts(), 1);
    assert.ok(db.prepare("SELECT 1 FROM bot_retained_groups WHERE kind='history' AND id=?").get(live.id));
    assert.equal(repo.runs(bot, owner).find(run => run.id === expired[0]!.id)?.files?.[0]?.name, "output.bin");
    db.prepare("UPDATE bot_runs SET updated_at=? WHERE id=?").run(now - 31 * 86_400_000, live.id);
    const aged = db.prepare("UPDATE bot_runs SET updated_at=? WHERE id=?");
    aged.run(now - 31 * 86_400_000, expired[0]!.id);
    aged.run(now - 31 * 86_400_000, expired[1]!.id);
    db.prepare("UPDATE bot_runs SET usage_pending=1 WHERE id=?").run(expired[1]!.id);
    const get = db.prepare("SELECT 1 FROM bot_runs WHERE id=?");
    await cleanup(now - 30 * 86_400_000);
    assert.equal(get.get(expired[0]!.id), undefined, "eligible records are removed by the background worker");
    assert.ok(get.get(expired[1]!.id), "unsettled usage retains its record");
    assert.equal(repo.download(bot, owner, live.id, 0)?.content.byteLength, 3);
    const changes = db.prepare("PRAGMA data_version");
    const before = changes.get()?.data_version;
    assert.equal((await cleanup()).nextExpiry, nextLive);
    assert.equal(changes.get()?.data_version, before, "empty cleanup performs no writes");
    plane.projects.remove(project.id);
    assert.equal(usage(), 0, "cascade deletion releases the storage counter");
    assert.equal(contexts(), 0);
  } finally {
    plane.database.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("workspaces and history share the Bot and host limits, with room reserved for work", () => {
  const plane = openControlPlane(":memory:");
  try {
    const repo = new BotRepository(plane.database), sql = plane.database.sql, owner = plane.identity.ownerId;
    const project = plane.projects.create({ id: "limits", name: "Limits", summary: "", path: "unused" });
    const create = (limit: number | null, retainHistory = true) => repo.create(project.id, plane.agents.create(project.id).id, owner, "Bot", "", true,
      { retainedMiB: limit, retainHistory });
    const authorLimited = create(1), another = create(null), disabled = create(null, false);
    const version: BotVersion = { executionVersion: 2, name: "Bot", description: "", instructions: "",
      model: { provider: "example", id: "model", connectionHash: "test" } };
    const cached = sql.prepare(`SELECT c.bytes,c.expires_at,r.updated_at FROM bot_retained_groups c
      JOIN bot_runs r ON r.id=c.run_id WHERE c.kind='history' AND c.id=?`);
    const conversation = randomUUID();
    const save = (bot: typeof authorLimited, caller: string, id = conversation, workBytes = 0, historyBytes = 700_000) => {
      const run = repo.enqueue(bot, caller, randomUUID(), { text: "Hello", conversationId: id,
        attachments: [{ name: "fixture.png", content: Buffer.of(0) }] }, version, { perCaller: 1, perBot: 1, host: 1 },
        { product: "shared", accountSubject: caller, maximum: 1000, sealedReceipt: "fixture" });
      assert.equal(repo.take(Date.now() + 30_000)?.id, run.id);
      const content = Buffer.alloc(workBytes);
      repo.complete(run.id, { text: "Delivered", files: [],
        ...(workBytes ? { work: { entries: [{ name: "source", size: content.length, executable: false,
          sha: createHash("sha256").update(content).digest("hex") }], changed: new Map([["source", content]]) } } : {}),
        checkpoint: { through: 0, attachments: historyBytes ?
          [{ type: "image", mimeType: "image/png", data: "A".repeat(historyBytes) }] : [] } });
      assert.equal(repo.run(bot, caller, run.id)?.status, "completed");
      return cached.get(run.id);
    };
    assert.deepEqual(repo.hostPolicy.read(), { retentionDays: 7, totalMiB: 512 });
    repo.hostPolicy.save({ retentionDays: 3, totalMiB: 2 });
    const first = save(authorLimited, "caller-a")!;
    assert.equal(Number(first.expires_at) - Number(first.updated_at), 3 * 86_400_000);
    assert.equal(save(authorLimited, "caller-b", conversation, 300_000, 100), undefined,
      "work can use the remaining quota while history leaves capacity available");
    const usage = (bot: typeof authorLimited) => Number(sql.prepare("SELECT retained_bytes FROM bots WHERE id=?").get(bot.id)?.retained_bytes);
    assert.equal(usage(authorLimited), Number(first.bytes) + 300_512);
    assert.ok(save(another, "caller-b", conversation, 0, 400_000));
    assert.equal(save(disabled, "caller-a"), undefined);
    assert.equal(save(create(null), "caller-c", conversation, 0, 600_000), undefined,
      "another Bot cannot bypass the shared host budget");
    repo.hostPolicy.save({ retentionDays: 1, totalMiB: 1 });
    assert.equal(sql.prepare("SELECT count(*) n FROM bot_retained_groups WHERE kind='history'").get()?.n, 2,
      "lowering limits does not delete live data");
    repo.deleteConversations(authorLimited, "caller-a", conversation);
    assert.equal(usage(authorLimited), 300_512);
    repo.deleteConversations(authorLimited, "caller-b", conversation);
    assert.equal(usage(authorLimited), 0);
    repo.deleteConversations(another, "caller-b", conversation);
    assert.ok(save(authorLimited, "caller-new", randomUUID()), "the next run can use reclaimed space");
  } finally { plane.database.close(); }
});

test("engineering and extension data stay usable until background cleanup deletes each expired tree", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-bot-work-expiry-")), file = join(root, "control.sqlite");
  const plane = openControlPlane(file);
  const clean = () => new Promise<void>((resolve, reject) => {
    const worker = new Worker(new URL("./maintenance-worker.ts", import.meta.url), {
      workerData: { databaseFile: file }, execArgv: ["--experimental-strip-types"],
    });
    worker.once("error", reject);
    worker.once("exit", code => code === 0 ? resolve() : reject(new Error(`Cleanup exited with code ${code}`)));
  });
  try {
    const project = plane.projects.create({ id: "work-expiry", name: "Expiry", summary: "", path: "unused" });
    const db = plane.database.sql, repo = new BotRepository(plane.database), owner = plane.identity.ownerId;
    const bot = repo.updateProfile(
      repo.create(project.id, plane.agents.create(project.id).id, owner, "Test", "", true, { retainedMiB: 1 }),
      { outputRetentionDays: 3 });
    const version: BotVersion = { executionVersion: 2, name: "Test", description: "", instructions: "",
      model: { provider: "example", id: "model", connectionHash: "test" } };
    const enqueue = (conversationId: string) => {
      const queued = repo.enqueue(bot, owner, randomUUID(), { text: "Modify the source", conversationId }, version,
        { perCaller: 4, perBot: 4, host: 4 });
      const current = repo.take(Date.now() + 40_000)!;
      assert.equal(current.id, queued.id);
      return current;
    };
    const content = Buffer.from("source");
    const paths = ["source.txt", "second.txt"];
    const work = { entries: paths.map(name => ({ name, sha: createHash("sha256").update(content).digest("hex"),
      size: content.length, executable: false })), changed: new Map(paths.map(name => [name, content])) };
    const runtimeData = { entries: [{ ...work.entries[0]!, name: "state.txt" }], changed: new Map([["state.txt", content]]) };
    const create = () => {
      const conversation = randomUUID(), current = enqueue(conversation);
      repo.complete(current.id, { text: "Done", files: [{ name: "package.bin", content: Buffer.of(0) }], work, runtimeData });
      return { conversation, run: current.id };
    };
    const expiring = create(), active = create(), live = create();
    const runtimeId = (id: string) => `runtime:${id}`;
    const expiryOf = (id: string) => Number(db.prepare(
      "SELECT expires_at FROM bot_retained_groups WHERE kind='workspace' AND id=?").get(id)?.expires_at);
    const updated = Number(db.prepare("SELECT updated_at FROM bot_runs WHERE id=?").get(live.run)?.updated_at);
    assert.equal(expiryOf(runtimeId(live.run)) - updated, 3 * 86_400_000);
    assert.throws(() => repo.updateProfile(bot, { outputRetentionDays: 31 }), /constraint/i);
    const past = Date.now() - 1000;
    for (const { conversation } of [active, expiring]) {
      db.prepare("UPDATE bot_retained_groups SET expires_at=? WHERE kind='workspace' AND conversation_id=?").run(past, conversation);
    }
    const pin = enqueue(active.conversation);
    assert.equal(repo.conversation(bot, owner, expiring.conversation).workExpiresAt, past);
    const itemCount = (id: string) => db.prepare("SELECT count(*) AS n FROM bot_retained_items WHERE kind='workspace' AND group_id=?").get(id)?.n;
    const exists = (id: string) => !!db.prepare("SELECT 1 FROM bot_retained_groups WHERE kind='workspace' AND id=?").get(id);
    const directory = (id: string) => plane.database.botFiles.directory(String(db.prepare(
      "SELECT storage_key FROM bot_retained_groups WHERE kind='workspace' AND id=?").get(id)?.storage_key));
    const oldTree = directory(expiring.run), activeTree = directory(active.run), liveTree = directory(live.run);
    const expiredRuntime = directory(runtimeId(expiring.run)), activeRuntime = directory(runtimeId(active.run));
    assert.equal(itemCount(expiring.run), 2);
    assert.ok(existsSync(join(oldTree, "second.txt")));
    const exporting = repo.exportWorkspace(bot, owner, live.conversation)!;
    assert.equal(repo.exportWorkspace(bot, "other-caller", live.conversation), undefined);
    assert.throws(() => repo.exportWorkspace(bot, owner, live.conversation), /正在导出/);
    const server = createServer((_request, response) => {
      void sendBotWorkspace(response, exporting).catch(error => response.destroy(error));
    }).listen(0, "127.0.0.1");
    try {
      await once(server, "listening");
      const address = server.address();
      assert.ok(address && typeof address === "object");
      const response = await fetch(`http://127.0.0.1:${address.port}`);
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.equal(Number(response.headers.get("content-length")), bytes.byteLength);
      const zip = await fromBufferPromise(bytes);
      const names: string[] = [];
      for await (const entry of zip.eachEntry()) {
        names.push(entry.fileName);
        const stream = await zip.openReadStreamPromise(entry);
        const chunks = [];
        for await (const chunk of stream) chunks.push(chunk);
        assert.deepEqual(Buffer.concat(chunks), content);
      }
      assert.deepEqual(names.sort(), [...paths].sort());
      assert.equal(db.prepare("SELECT count(*) n FROM bot_workspace_exports").get()?.n, 0);
    } finally { server.close(); }
    await clean();
    assert.ok(!exists(expiring.run));
    assert.ok(!existsSync(oldTree), "the expired engineering tree is removed as a directory");
    assert.ok(existsSync(activeTree) && existsSync(liveTree), "retention and the running lease protect both live trees");
    assert.ok(!existsSync(expiredRuntime) && existsSync(activeRuntime));
    assert.equal(itemCount(expiring.run), 0);
    assert.equal(itemCount(active.run), 2, "active work pins all files, even when it began after the deadline");
    assert.equal(itemCount(live.run), 2);
    assert.equal(repo.conversation(bot, owner, expiring.conversation).workExpiresAt, undefined);
    const fresh = enqueue(expiring.conversation);
    assert.deepEqual(fresh.input.work?.entries, []);
    assert.deepEqual(fresh.input.runtimeData?.entries, []);
    repo.cancel(bot, owner, fresh.id);
    assert.deepEqual(Buffer.from(pin.input.work!.read("source.txt")), content);
    assert.deepEqual(Buffer.from(pin.input.runtimeData!.read("state.txt")), content);
    assert.ok(repo.download(bot, owner, expiring.run, 0), "a workspace deadline does not revoke a live delivery");
    repo.cancel(bot, owner, pin.id);
    await clean();
    assert.ok(!exists(active.run));
    assert.ok(!existsSync(activeRuntime));
    assert.ok(exists(live.run));

    const noChange = enqueue(live.conversation);
    const unchangedExpiry = repo.conversation(bot, owner, live.conversation).workExpiresAt;
    const runtimeExpiry = expiryOf(runtimeId(live.run));
    repo.complete(noChange.id, { text: "No changes", files: [], work: { entries: work.entries, changed: new Map() },
      runtimeData: { entries: runtimeData.entries, changed: new Map() } });
    assert.equal(repo.conversation(bot, owner, live.conversation).workExpiresAt, unchangedExpiry);
    assert.equal(expiryOf(runtimeId(live.run)), runtimeExpiry);

    const noGrowth = enqueue(live.conversation);
    const bigger = Buffer.alloc(1024 * 1024);
    assert.throws(() => repo.complete(noGrowth.id, { text: "Too large", files: [], work: {
      entries: [{ ...work.entries[0]!, size: bigger.length, sha: createHash("sha256").update(bigger).digest("hex") }],
      changed: new Map([["source.txt", bigger]]),
    } }), /暂存空间已满/);
    assert.deepEqual(Buffer.from(noGrowth.input.work!.read("source.txt")), content);
    repo.cancel(bot, owner, noGrowth.id);
    const emptied = enqueue(live.conversation);
    repo.complete(emptied.id, { text: "Removed the source", files: [], work: { entries: [], changed: new Map() } });
    assert.equal(repo.conversation(bot, owner, live.conversation).workExpiresAt, undefined);
    assert.ok(!exists(live.run));
    plane.database.checkIntegrity();
  } finally {
    plane.database.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("Bot runtime and work share quota and commit atomically", () => {
  const plane = openControlPlane(":memory:");
  try {
    const repo = new BotRepository(plane.database), sql = plane.database.sql, owner = plane.identity.ownerId;
    const project = plane.projects.create({ id: "runtime-quota", name: "Limits", summary: "", path: "unused" });
    const makeBot = () => repo.create(project.id, plane.agents.create(project.id).id, owner, "Bot", "", true, { retainedMiB: 1 });
    const bot = makeBot(), otherBot = makeBot(), conversation = randomUUID();
    repo.hostPolicy.save({ retentionDays: 7, totalMiB: 1 });
    const version: BotVersion = { executionVersion: 2, name: "Bot", description: "", instructions: "",
      model: { provider: "example", id: "model", connectionHash: "test" } };
    const enqueue = (target = bot, caller = owner, chat = conversation) => {
      const queued = repo.enqueue(target, caller, randomUUID(), { text: "Continue", conversationId: chat }, version,
        { perCaller: 1, perBot: 1, host: 1 }, { product: "test", accountSubject: caller, maximum: 1000, sealedReceipt: "test" });
      const run = repo.take(Date.now() + 30_000)!;
      assert.equal(run.id, queued.id);
      return run;
    };
    const change = (name: string, size: number) => {
      const bytes = Buffer.alloc(size);
      return { entries: [{ name, size, sha: createHash("sha256").update(bytes).digest("hex"), executable: false }],
        changed: new Map([[name, bytes]]) };
    };
    const reply = { text: "Done", files: [] };
    const first = enqueue();
    repo.complete(first.id, { ...reply, work: change("work.txt", 100_000), runtimeData: change("state.txt", 800_000) });
    const moveSpace = enqueue();
    assert.equal(moveSpace.input.runtimeData?.read("state.txt").byteLength, 800_000);
    repo.complete(moveSpace.id, { ...reply, work: change("work.txt", 800_000), runtimeData: change("state.txt", 100_000) });
    assert.equal(repo.run(bot, owner, moveSpace.id)?.status, "completed");
    assert.equal(sql.prepare("SELECT retained_bytes FROM bots WHERE id=?").get(bot.id)?.retained_bytes, 901_024);
    assert.equal(sql.prepare("SELECT bytes FROM bot_file_usage").get()?.bytes, 901_024);
    for (const target of [bot, otherBot]) {
      const unrelated = enqueue(target, "other-caller");
      assert.deepEqual(unrelated.input.runtimeData?.entries, []);
      assert.throws(() => repo.complete(unrelated.id, { ...reply, runtimeData: change("state.txt", 200_000) }),
        (error: unknown) => error instanceof BotRunFailure && error.code === "storage");
      repo.fail(unrelated.id, "storage");
    }
    const cancelled = enqueue();
    repo.cancel(bot, owner, cancelled.id);
    repo.complete(cancelled.id, { ...reply, runtimeData: change("state.txt", 1) });
    const stillSaved = enqueue();
    assert.equal(stillSaved.input.runtimeData?.read("state.txt").byteLength, 100_000);
    // Failing to admit an output must roll back changes to both previously saved trees.
    assert.throws(() => repo.complete(stillSaved.id, { ...reply,
      work: change("work.txt", 200_000), runtimeData: change("state.txt", 200_000),
      files: [{ name: "delivery.bin", content: Buffer.alloc(800_000) }] }));
    repo.fail(stillSaved.id, "storage");
    const after = enqueue();
    assert.equal(after.input.work?.read("work.txt").byteLength, 800_000);
    assert.equal(after.input.runtimeData?.read("state.txt").byteLength, 100_000);
    repo.deleteConversations(bot, owner, conversation);
    assert.equal(sql.prepare("SELECT bytes FROM bot_file_usage").get()?.bytes, 0);
    assert.equal(sql.prepare("SELECT count(*) AS n FROM bot_retained_groups").get()?.n, 0);
    plane.database.checkIntegrity();
  } finally { plane.database.close(); }
});

test("generated files are read on demand and only in their original Bot and caller conversation", () => {
  const plane = openControlPlane(":memory:");
  try {
    const repo = new BotRepository(plane.database), sql = plane.database.sql;
    const project = plane.projects.create({ id: "generated", name: "Generated", summary: "", path: "unused" });
    const create = () => repo.create(project.id, plane.agents.create(project.id).id, plane.identity.ownerId, "Bot", "", true);
    const bot = create(), otherBot = create(), conversationId = randomUUID();
    const version: BotVersion = { name: "Bot", description: "", instructions: "",
      model: { provider: "example", id: "model", connectionHash: "test" } };
    const take = (identity = bot, caller = "caller-a", conversation = conversationId) => {
      const run = repo.enqueue(identity, caller, randomUUID(), { text: "Continue", conversationId: conversation },
        version, { perCaller: 1, perBot: 1, host: 1 },
        { product: "shared", accountSubject: caller, maximum: 1000, sealedReceipt: "fixture" });
      const work = repo.take(Date.now() + 30_000)!;
      assert.equal(run.id, work.id);
      return work;
    };
    const produced = take(), file = { name: "result.txt", content: Buffer.from("scope-bound output") };
    repo.complete(produced.id, { text: "Done", files: [file] });
    const handle = `${produced.id}:0`, followup = take(), source = followup.input.generatedFiles!;
    assert.deepEqual(followup.input.attachments, []);
    assert.deepEqual(source.list(), [{ id: handle, name: file.name, size: file.content.length }]);
    assert.equal(source.read(handle, 1), undefined);
    const workingCopy = Buffer.from(source.read(handle, 100)!.content);
    workingCopy.fill(0);
    assert.equal(Buffer.from(source.read(handle, 100)!.content).toString(), "scope-bound output");
    repo.cancel(bot, "caller-a", followup.id);
    for (const [target, caller, conversation] of [[otherBot, "caller-a", conversationId],
      [bot, "caller-b", conversationId], [bot, "caller-a", randomUUID()]] as const) {
      const work = take(target, caller, conversation), scoped = work.input.generatedFiles!;
      assert.deepEqual(scoped.list(), []);
      assert.equal(scoped.read(handle, 100), undefined);
      repo.cancel(target, caller, work.id);
    }
    sql.prepare("UPDATE bot_runs SET outputs_expire_at=0 WHERE id=?").run(produced.id);
    assert.deepEqual(source.list(), []);
    assert.equal(source.read(handle, 100), undefined);
  } finally { plane.database.close(); }
});
