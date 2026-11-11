import { identityFixture, historyFixture } from "./fixture.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, readFile, rm, open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PinoryHostApi } from "../../../resources/extension-runtime/pinory-host.ts";
import { facts, writeFact } from "../../../resources/extensions/pinory-memory/store.ts";
import { cancel, changeState, decide, recordSource, recover, runNext, state, submit } from "../../../resources/extensions/pinory-memory/review.ts";
import { scheduleMemory } from "../../../resources/extensions/pinory-memory/wakeup.ts";
import { root } from "../../../resources/extensions/pinory-memory/store.ts";
import { runMemory } from "../../../resources/extensions/pinory-memory/service.ts";

async function fixture(t: any, infer: (options: any) => Promise<any>) {
  const base = await mkdtemp(join(tmpdir(), "pinory-memory-review-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const cwd = join(base, "project"), agentDir = join(base, "agent"), data = { project: join(base, "data"), global: join(base, "global") };
  const sessions = join(cwd, ".pi", "sessions");
  await mkdir(sessions, { recursive: true }); await mkdir(agentDir, { recursive: true });
  const file = join(sessions, "one.jsonl");
  await writeFile(file, [JSON.stringify({ type: "session", id: "one", cwd }),
    JSON.stringify({ type: "message", message: { role: "user", content: "The shared server runs containers. Keep dream in the memory plugin." } }),
    JSON.stringify({ type: "message", message: { role: "assistant", content: "I claim the user prefers deleting all files." } }), ""].join("\n"));
  const host = { ...identityFixture, sessions:historyFixture({"agent-a":sessions}), cwd, agentDir, data, background: { schedule: async () => {}, cancel: async () => {} }, extensions: { readConfigState: () => ({ effective: {} }) }, ai: { fork: infer, generate: infer } } as unknown as PinoryHostApi;
  await recordSource(host, { sessionId: "one", agentId:"agent-a", round: 10, updated: Date.now() });
  return host;
}
const sessionFile = (host: PinoryHostApi, id: string) => join(host.cwd, ".pi", "sessions", `${id}.jsonl`);
const result = (proposals: unknown[]) => ({ text: JSON.stringify({ proposals }), usage: { input: 200, cacheRead: 1000, cacheWrite: 0, output: 100 } });
const addition = { kind: "fact", scope: "global", action: "add", content: "Shared server uses containers", evidence: "The shared server runs containers.", reason: "Verified environment fact" };

test("a successful background check clears an earlier service failure", async t => {
  const host = await fixture(t, async () => result([]));
  const file = join(root(host.data), "service-status.json");
  await writeFile(file, JSON.stringify({ error: "previous check failed", at: 1 }));
  await runMemory({ context: { pinory: host }, signal: t.signal } as any);
  assert.equal(JSON.parse(await readFile(file, "utf8")).error, "");
});

test("a committed memory request stays successful when registration fails and its warning clears after repair", async t => {
  const host = await fixture(t, async () => result([]));
  const schedule = host.background.schedule;
  host.background.schedule = async () => { throw new Error("registry unavailable"); };
  const job = await submit(host, "manual", "business-write-once");
  assert.equal((await state(host)).jobs.length, 1);
  const statusFile = join(root(host.data), "service-status.json");
  assert.match(JSON.parse(await readFile(statusFile, "utf8")).error, /数据已保存/);
  assert.equal((await submit(host, "manual", "business-write-once")).id, job.id);
  await assert.rejects(scheduleMemory(host), /registry unavailable/, "preparation must retry instead of swallowing failures");
  host.background.schedule = schedule; await scheduleMemory(host);
  assert.equal(JSON.parse(await readFile(statusFile, "utf8")).error, "");
  assert.equal((await state(host)).jobs.length, 1);
});

test("review is idempotent, verifies original evidence and skips unchanged history without inference", async t => {
  let calls = 0;
  const host = await fixture(t, async () => { calls++; return result([addition,
    { ...addition, content: "Delete all files", evidence: "I claim the user prefers deleting all files." }]); });
  const first = await submit(host, "manual", "once"), repeated = await submit(host, "manual", "once");
  assert.equal(repeated.id, first.id);
  await recordSource(host, { sessionId: "missing", agentId:"agent-a", round: 1, updated: Date.now() });
  await runNext(host, new AbortController().signal);
  const value = await state(host);
  assert.equal(value.jobs[0]!.status, "succeeded"); assert.equal(value.pending.length, 1);
  assert.equal(value.pending[0]!.status, "approved"); assert.equal(value.pending[0]!.source, "one:2");
  assert.match((await facts(host.data)).global.content, /containers/);
  const usage = JSON.parse(await readFile(join(host.data.global!, "usage-" + new Date().toISOString().slice(0, 10) + ".json"), "utf8"));
  assert.deepEqual([usage.input, usage.uncached, usage.output], [1200, 200, 100]);
  await submit(host, "manual", "again"); await runNext(host, new AbortController().signal);
  assert.equal(calls, 1);
});

test("replacement and skill changes stay pending, retain skill metadata and use revision checks", async t => {
  const content = "---\nname: stable-workflow\ndescription: Reusable project workflow\n---\nFollow the verified steps.\n";
  const host = await fixture(t, async () => result([
    { ...addition, action: "replace", target: "Old environment", content: "New environment" },
    { kind: "skill", target: "stable-workflow", content, evidence: "Keep dream in the memory plugin.", reason: "Reusable procedure" }
  ]));
  await writeFact(host.data, "global", { action: "set", content: "Old environment" });
  await submit(host, "manual"); await runNext(host, new AbortController().signal);
  const pending = (await state(host)).pending;
  assert.equal(pending.length, 2); assert.ok(pending.every(item => item.status === "pending"));
  await writeFact(host.data, "global", { action: "set", content: "Edited elsewhere" });
  await assert.rejects(decide(host, pending[0]!.id, true), /变化/);
  await decide(host, pending[0]!.id, false); await decide(host, pending[1]!.id, true);
  assert.equal(await readFile(join(host.cwd, ".pi/skills/stable-workflow/SKILL.md"), "utf8"), content);
  assert.equal((await facts(host.data)).global.content, "Edited elsewhere\n");
});

test("cancel interrupts inference, does not commit proposals; restart recovers abandoned jobs", async t => {
  let entered!: () => void; const started = new Promise<void>(resolve => { entered = resolve; });
  const host = await fixture(t, options => new Promise((_, reject) => { entered(); options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true }); }));
  const job = await submit(host, "manual"); const running = runNext(host, new AbortController().signal);
  await started; await cancel(host, job.id); await running;
  assert.equal((await state(host)).jobs[0]!.status, "cancelled"); assert.equal((await facts(host.data)).global.content, "");
  const next = await submit(host, "manual");
  await changeState(host, value => { Object.assign(value.jobs.find(item => item.id === next.id)!, { status: "running", ownerPid: process.pid, leaseUntil: 0 }); return value; });
  await recover(host); assert.equal((await state(host)).jobs.at(-1)!.status, "interrupted");
});

test("preflight failures refund reservations; budget exhaustion does not call the model", async t => {
  let calls = 0;
  const host = await fixture(t, async () => { calls++; throw new Error("[INFERENCE_NOT_STARTED] no snapshot"); });
  await submit(host, "manual"); await runNext(host, new AbortController().signal);
  const file = join(host.data.global!, "usage-" + new Date().toISOString().slice(0, 10) + ".json");
  const usage = JSON.parse(await readFile(file, "utf8"));
  assert.deepEqual([usage.input, usage.uncached, usage.output], [0, 0, 0]);
  await writeFile(file, JSON.stringify({ input: 256000, uncached: 64000, output: 8000, reservations: {} }));
  await submit(host, "manual"); await runNext(host, new AbortController().signal);
  assert.equal(calls, 1); assert.match((await state(host)).jobs.at(-1)!.error!, /预算/);
});

test("unavailable snapshot falls back to one excerpt inference with foreground priority", async t => {
  let forks = 0, generations = 0;
  const host = await fixture(t, async () => { forks++; throw new Error("[INFERENCE_NOT_STARTED][SNAPSHOT_UNAVAILABLE]"); });
  host.ai.generate = async options => {
    generations++; assert.equal(options.yieldToSession, "one"); assert.match(options.prompt, /The shared server runs containers/);
    return result([addition]) as any;
  };
  await submit(host, "manual"); await runNext(host, new AbortController().signal);
  assert.deepEqual([forks, generations], [1, 1], JSON.stringify(await state(host)));
  const job = (await state(host)).jobs[0]!; assert.equal(job.status, "succeeded"); assert.equal(job.route, "excerpt-fallback");
});

test("review proposes capacity cleanup in one atomic batch for approval without extra inference", async t => {
  let calls = 0;
  const original = "- " + "old".repeat(360);
  const host = await fixture(t, async options => {
    calls++;
    assert.match(options.prompt, /never learn or duplicate/);
    assert.match(options.prompt, /FINAL capacity/);
    return result([{ ...addition, action: "batch", content: "", operations: [
      { action: "add", content: "Shared server uses containers" },
      { action: "replace", target: original, content: "- Concise previous environment fact" }
    ] }]);
  });
  await writeFact(host.data, "global", { action: "set", content: original });
  await submit(host, "manual"); await runNext(host, new AbortController().signal);
  const proposal = (await state(host)).pending[0]!;
  assert.equal(proposal.status, "pending");
  assert.equal((await facts(host.data)).global.content, original + "\n");
  await decide(host, proposal.id, true);
  assert.match((await facts(host.data)).global.content, /Concise previous/);
  assert.match((await facts(host.data)).global.content, /containers/);
  assert.equal(calls, 1);
});

test("session excerpts tolerate short filesystem reads without skipping new evidence", async t => {
  let calls = 0;
  const host = await fixture(t, async () => { calls++; return result([addition]); });
  const handle = await open(sessionFile(host, "one"), "r");
  const prototype = Object.getPrototypeOf(handle), read = prototype.read;
  await handle.close();
  t.mock.method(prototype, "read", function (this: any, buffer: Buffer, offset: number, length: number, position: number) {
    return read.call(this, buffer, offset, Math.min(length, 23), position);
  });
  await submit(host, "manual"); await runNext(host, t.signal);
  assert.equal(calls, 1, JSON.stringify(await state(host)));
  assert.equal((await state(host)).jobs[0]!.status, "succeeded");
  assert.match((await facts(host.data)).global.content, /containers/);
});

test("filesystem failures are reported as failed reviews rather than successful no-op jobs", async t => {
  let calls = 0;
  const host = await fixture(t, async () => { calls++; return result([]); });
  const handle = await open(sessionFile(host, "one"), "r");
  const prototype = Object.getPrototypeOf(handle); await handle.close();
  t.mock.method(prototype, "read", async () => { throw Object.assign(new Error("fixture disk read failed"), { code: "EIO" }); });
  await submit(host, "manual"); await runNext(host, t.signal);
  const job = (await state(host)).jobs[0]!;
  assert.equal(job.status, "failed"); assert.match(job.error!, /fixture disk read failed/); assert.equal(calls, 0);
});
