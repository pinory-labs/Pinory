import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { SecurityApprovalsController } from "./security-approvals-controller.ts";
import type { Approval } from "./security-approvals.ts";

const approval: Approval = { id: "one", createdAt: new Date().toISOString(), expiresAt: null,
  request: { capability: "file.write", operation: "write", principal: { projectId: "A" } } };
const options = { projectId: "A", enabled: true, grantView: false, active: false };
const tick = async () => { for (let index = 0; index < 10; index++) await Promise.resolve(); };
const deferred = () => {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { promise, resolve };
};
function environment(t: TestContext) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "document");
  const target = Object.assign(new EventTarget(), { visibilityState: "visible" });
  Object.defineProperty(globalThis, "document", { configurable: true, value: target });
  const disposers: Array<() => void> = [];
  t.after(() => {
    for (const dispose of disposers) dispose();
    if (previous) Object.defineProperty(globalThis, "document", previous);
    else Reflect.deleteProperty(globalThis, "document");
    t.mock.restoreAll();
  });
  return { connect(controller: SecurityApprovalsController) { disposers.push(controller.connect()); } };
}

test("old project reads and decisions cannot publish into a new project", async t => {
  const env = environment(t), old = deferred();
  t.mock.method(globalThis, "fetch", (url: string) => String(url).includes("projectId=A") ? old.promise
    : Promise.resolve(Response.json({ approvals: [{ ...approval, id: "B" }] })));
  const queue = new SecurityApprovalsController(options);
  env.connect(queue);
  queue.updateOptions({ ...options, projectId: "B" });
  await tick();
  old.resolve(Response.json({ approvals: [approval] }));
  await tick();
  await queue.decide(approval, "approve");
  assert.deepEqual(queue.getSnapshot().approvals.map(item => item.id), ["B"]);
});

test("a decision is submitted once and an older GET cannot resurrect its card", async t => {
  const env = environment(t), read = deferred(), decision = deferred();
  let reads = 0, mutations = 0;
  t.mock.method(globalThis, "fetch", (_url: string, init?: RequestInit) => {
    if (init?.method === "POST") { mutations++; return decision.promise; }
    reads++;
    return reads === 2 ? read.promise : Promise.resolve(Response.json({ approvals: reads === 1 ? [approval] : [] }));
  });
  const queue = new SecurityApprovalsController(options);
  env.connect(queue); await tick();
  const oldRead = queue.refresh();
  const first = queue.decide(approval, "approve", "once");
  await queue.decide(approval, "approve", "once");
  assert.equal(mutations, 1);
  decision.resolve(Response.json({ success: true }));
  await first;
  read.resolve(Response.json({ approvals: [approval] }));
  await oldRead;
  assert.deepEqual(queue.getSnapshot().approvals, []);
  assert.equal(queue.getSnapshot().busyId, "");
});

test("disconnect aborts requests and reconnect uses only the current generation", async t => {
  environment(t);
  const first = deferred(); let signal: AbortSignal | undefined, count = 0;
  t.mock.method(globalThis, "fetch", (_url: string, init?: RequestInit) => {
    if (++count === 1) { signal = init?.signal as AbortSignal; return first.promise; }
    return Promise.resolve(Response.json({ approvals: [] }));
  });
  const queue = new SecurityApprovalsController(options);
  const disconnect = queue.connect(); disconnect();
  assert.equal(signal?.aborted, true);
  const stop = queue.connect();
  first.resolve(Response.json({ approvals: [approval] }));
  await tick();
  assert.deepEqual(queue.getSnapshot().approvals, []);
  stop();
});

test("returning to a tab refreshes even while a cancelled background read is settling",async t=>{
  const env=environment(t),old=deferred();let calls=0;
  t.mock.method(globalThis,"fetch",()=>++calls===1?old.promise:Promise.resolve(Response.json({approvals:[approval]})));
  const queue=new SecurityApprovalsController(options);env.connect(queue);
  Object.assign(document,{visibilityState:"hidden"});document.dispatchEvent(new Event("visibilitychange"));
  Object.assign(document,{visibilityState:"visible"});document.dispatchEvent(new Event("visibilitychange"));await tick();
  assert.equal(calls,2);old.resolve(Response.json({approvals:[]}));await tick();
  assert.deepEqual(queue.getSnapshot().approvals.map(a=>a.id),[approval.id]);
});
