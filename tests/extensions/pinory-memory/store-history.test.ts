import { historyFixture } from "./fixture.ts";
import { agentRoot, forAgent } from "../../../resources/extensions/pinory-memory/context.ts";
import type { PinoryHostApi } from "../../../resources/extension-runtime/pinory-host.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, appendFile, rm, readFile, readdir, open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { once } from "node:events";
import { facts, limits, locked, promptFacts, revision, writeFact } from "../../../resources/extensions/pinory-memory/store.ts";
import { indexAgentHistory, searchHistory } from "../../../resources/extensions/pinory-memory/history.ts";

test("terminating a memory worker releases its lock while the host PID stays alive", async t => {
  const base = await mkdtemp(join(tmpdir(), "pinory-memory-worker-lock-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const file = join(base, "shared"), module = new URL("../../../resources/extensions/pinory-memory/store.ts", import.meta.url).href;
  const worker = new Worker(`const {parentPort,workerData}=require('node:worker_threads');
    import(workerData.module).then(({locked})=>locked(workerData.file,async()=>{
      parentPort.postMessage('locked'); await new Promise(()=>{});
    })); setInterval(()=>{},1000);`, { eval: true, workerData: { module, file } });
  t.after(() => worker.terminate());
  await once(worker, "message");
  await assert.rejects(locked(file, async () => assert.fail("live owner must keep its lock"), AbortSignal.timeout(100)), /abort|timeout/i);
  await worker.terminate();
  assert.equal(await locked(file, async () => "recovered"), "recovered");
});

test("facts enforce scope, exact edits, capacity, revisions and concurrent writers", async t => {
  const base = await mkdtemp(join(tmpdir(), "pinory-memory-store-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const data = { project: join(base, "project"), global: join(base, "global") };
  const saved = await writeFact(data, "global", { action: "add", content: "Shared environment uses containers" });
  assert.equal((await facts(data)).global.revision, saved.revision);
  assert.equal((await facts(data)).project.content, "");
  assert.equal((await writeFact(data, "global", { action: "add", content: "Shared environment uses containers" })).changed, false);
  await assert.rejects(writeFact(data, "global", { action: "set", content: "x", expectedRevision: revision("") }), /变化/);
  await assert.rejects(writeFact(data, "user" as any, { action: "set", content: "x" }), /scope/);
  await assert.rejects(writeFact(data, "project", { action: "add", content: "x".repeat(limits.project + 1) }), /容量/);
  await assert.rejects(writeFact(data, "invalid" as any, { action: "set", content: "x" }), /scope/);
  await assert.rejects(writeFact(data, "global", { action: "set", content: "sk-" + "a".repeat(30) }), /凭据/);
  const concurrent = await Promise.allSettled(["first", "second"].map(content => writeFact(data, "project", { action: "set", content, expectedRevision: revision("") })));
  assert.equal(concurrent.filter(item => item.status === "fulfilled").length, 1);
  await writeFact(data, "global", { action: "set", content: "alpha alpha" });
  await assert.rejects(writeFact(data, "global", { action: "remove", target: "alpha" }), /唯一/);
  await writeFact(data, "global", { action: "replace", target: "alpha alpha", content: "beta" });
  await writeFact(data, "global", { action: "remove", target: "beta" });
  assert.equal((await facts(data)).global.content, "");
  await assert.rejects(writeFact(data, "project", { action: "set", content: "cancelled", signal: AbortSignal.abort() }));
  assert.notEqual((await facts(data)).project.content, "cancelled\n");
});

test("atomic cleanup checks final size, rolls back failures and archives replaced knowledge", async t => {
  const base = await mkdtemp(join(tmpdir(), "pinory-memory-batch-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const data = { global: join(base, "global"), project: join(base, "project") };
  const original = "- " + "旧".repeat(limits.project - 2);
  const first = await writeFact(data, "project", { action: "set", content: original });
  // The first operation exceeds the cap; only the complete transaction must fit.
  const saved = await writeFact(data, "project", { action: "batch", expectedRevision: first.revision, operations: [
    { action: "add", content: "新的部署事实" }, { action: "replace", target: original, content: "- 已合并的部署事实" }
  ] });
  assert.match(saved.content, /新的部署事实/);
  assert.match(saved.content, /已合并/);
  const archives = await readdir(join(data.project, "archive"));
  assert.equal(archives.length, 1);
  assert.equal(await readFile(join(data.project, "archive", archives[0]!), "utf8"), first.content);
  await assert.rejects(writeFact(data, "project", { action: "batch", operations: [
    { action: "remove", target: "- 已合并的部署事实" }, { action: "replace", target: "missing", content: "bad" }
  ] }), /唯一/);
  await assert.rejects(writeFact(data, "project", { action: "batch", operations: [{ action: "add", content: "满".repeat(1101) }] }), /容量/);
  assert.equal((await facts(data)).project.content, saved.content);
  assert.equal((await readdir(join(data.project, "archive"))).length, 1);
  const unicode = "😀".repeat(limits.global);
  await writeFact(data, "global", { action: "set", content: unicode });
  assert.equal((await facts(data)).global.used, limits.global);
});

test("prompt reads ignore legacy profiles and cap external files without changing their contents", async t => {
  const base = await mkdtemp(join(tmpdir(), "pinory-memory-bounds-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const data = { global: join(base, "global"), project: join(base, "project") };
  await mkdir(data.global); await mkdir(data.project);
  await writeFile(join(data.global, "USER.md"), "legacy profile must never be injected");
  const oversized = "- 完整的环境事实\n" + "大".repeat(100_000) + "\n- hidden end";
  await writeFile(join(data.global, "MEMORY.md"), oversized);
  await writeFact(data, "project", { action: "set", content: "- 项目事实" });
  const prompt = await promptFacts(data);
  assert.deepEqual(Object.keys(prompt), ["global", "project"]);
  assert.equal(prompt.global.content, "- 完整的环境事实");
  assert.equal(prompt.global.truncated, true);
  assert.equal(prompt.project.truncated, false);
  assert.ok([...prompt.global.content].length <= limits.global);
  assert.doesNotMatch(JSON.stringify(prompt), /legacy profile|hidden end/);
  assert.equal((await facts(data)).global.overLimit, true);
  assert.equal(await readFile(join(data.global, "MEMORY.md"), "utf8"), oversized);
  await writeFile(join(data.global, "MEMORY.md"), "长".repeat(100_000));
  assert.equal((await promptFacts(data)).global.content, "");
});

test("prompt and history reads complete short disk reads", async t => {
  const base = await mkdtemp(join(tmpdir(), "pinory-memory-short-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const data = { global: join(base, "global"), project: join(base, "project") };
  await writeFact(data, "project", { action: "set", content: "- 完整的项目部署信息，包含中文和结尾" });
  const handle = await open(join(data.project, "MEMORY.md"), "r"), prototype = Object.getPrototypeOf(handle), read = prototype.read;
  await handle.close();
  t.mock.method(prototype, "read", function (this: any, buffer: Buffer, offset: number, length: number, position: number) {
    return read.call(this, buffer, offset, Math.min(length, 3), position);
  });
  assert.equal((await promptFacts(data)).project.content, "- 完整的项目部署信息，包含中文和结尾");
  const sessions = join(base, "sessions"); await mkdir(sessions);
  await writeFile(join(sessions, "one.jsonl"), JSON.stringify({ type: "session", id: "one", cwd: base }) + "\n" + message("shortreadneedle") + "\n");
  await indexAgentHistory({data,sessions:historyFixture({"agent-a":sessions})} as PinoryHostApi,"agent-a");
  assert.equal((await searchHistory(agentRoot(forAgent(data,"agent-a")), "shortreadneedle"))[0]?.session, "one");
});

const message = (content: string) => JSON.stringify({ type: "message", message: { role: "user", content } });
test("history indexes Chinese, late text and complete appended lines with source isolation", async t => {
  const base = await mkdtemp(join(tmpdir(), "pinory-memory-history-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const sessions = join(base, "sessions"), project = join(base, "project");
  const host={data:{project:join(base,"index")},sessions:historyFixture({"agent-a":sessions})} as PinoryHostApi;
  const dir=agentRoot(forAgent(host.data,"agent-a"));
  await mkdir(sessions);
  const file = join(sessions, "one.jsonl"), other = join(base, "other.jsonl");
  const header = JSON.stringify({ type: "session", cwd: project, id: "one" }) + "\n";
  const first = message("word ".repeat(200) + "记忆整理只属于插件");
  await writeFile(file, header + first + "\n" + message("unfinishedneedle"));
  await writeFile(other, JSON.stringify({ type: "session", cwd: join(base, "other"), id: "other" }) + "\n" + message("privateword") + "\n");
  // An interrupted/corrupt session must not make every history search fail.
  await writeFile(join(sessions, "null-header.jsonl"), "null\n" + message("corrupt-private") + "\n");
  await writeFile(join(sessions, "bad-header.jsonl"), "{incomplete\n" + message("malformed-private") + "\n");
  assert.equal(await indexAgentHistory(host,"agent-a"), 1);
  const chinese = await searchHistory(dir, "记忆整理");
  assert.equal(chinese[0]?.session, "one"); assert.equal(chinese[0]?.line, 2);
  assert.match(chinese[0]!.content, /记忆整理/);
  assert.equal((await searchHistory(dir, "梦")).length, 0);
  assert.equal((await searchHistory(dir, "忆")).length, 1);
  assert.equal((await searchHistory(dir, "unfinishedneedle")).length, 0);
  assert.equal((await searchHistory(dir, "privateword")).length, 0);
  assert.equal((await searchHistory(dir, "malformed-private")).length, 0);
  await appendFile(file, "\n" + message("appendneedle") + "\n");
  assert.equal(await indexAgentHistory(host,"agent-a"), 2);
  assert.equal((await searchHistory(dir, "unfinishedneedle"))[0]?.line, 3);
  assert.equal((await searchHistory(dir, "appendneedle"))[0]?.line, 4);
  assert.equal(await indexAgentHistory(host,"agent-a"), 0);
  await writeFile(file, header + message("rewrittenneedle") + "\n");
  await indexAgentHistory(host,"agent-a");
  assert.equal((await searchHistory(dir, "appendneedle")).length, 0);
  assert.equal((await searchHistory(dir, "rewrittenneedle")).length, 1);
  await assert.rejects(indexAgentHistory(host,"agent-a", AbortSignal.abort()));
  assert.equal((await searchHistory(dir, "rewrittenneedle")).length, 1);
  await rm(file); await indexAgentHistory(host,"agent-a");
  assert.equal((await searchHistory(dir, "rewrittenneedle")).length, 0);
});

test("Agent facts and search indexes stay separate while project facts remain common",async t=>{
  const base=await mkdtemp(join(tmpdir(),"pinory-agent-memory-"));t.after(()=>rm(base,{recursive:true,force:true}));
  const data={project:join(base,"data"),global:join(base,"global")},a=forAgent(data,"agent-a"),b=forAgent(data,"agent-b");
  await writeFact(a,"agent",{action:"add",content:"Alpha knowledge"});await writeFact(b,"agent",{action:"add",content:"Beta knowledge"});
  await writeFact(a,"project",{action:"add",content:"Common project knowledge"});
  assert.match((await facts(a)).agent.content,/Alpha/);assert.doesNotMatch((await facts(b)).agent.content,/Alpha/);assert.match((await facts(b)).project.content,/Common/);
  const sessionsA=join(base,"a"),sessionsB=join(base,"b");await mkdir(sessionsA);await mkdir(sessionsB);
  for(const [dir,word] of [[sessionsA,"alphaneedle"],[sessionsB,"betaneedle"]])await writeFile(join(dir!,"same-id.jsonl"),JSON.stringify({type:"session",id:"same-id",cwd:"/workspace"})+"\n"+message(word!)+"\n");
  const host={data,sessions:historyFixture({"agent-a":sessionsA,"agent-b":sessionsB})} as PinoryHostApi;
  await indexAgentHistory(host,"agent-a");await indexAgentHistory(host,"agent-b");
  assert.equal((await searchHistory(agentRoot(a),"alphaneedle")).length,1);assert.equal((await searchHistory(agentRoot(b),"alphaneedle")).length,0);
});
