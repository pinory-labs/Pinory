import assert from "node:assert/strict";
import test from "node:test";
import { BrowserWorkerRequests } from "./worker-requests.ts";
import { ExecutionTimeoutError } from "../../core/user-wait.ts";

const report = { kind: "browser_tool_failure", runId: "0123456789abcdef0123456789abcdef",
  completedSteps: 13, totalSteps: 41, code: "WORKFLOW_CANCELLED" };

for (const source of ["timeout", "upstream"] as const) test("Worker " + source + " waits for the terminal progress receipt", async () => {
  const sent: any[] = [], abort = new AbortController();
  const requests = new BrowserWorkerRequests(message => {
    const value = message as any; sent.push(value);
    if (value.method === "notifications/cancelled") setTimeout(() => requests.receive({ id: value.params.requestId,
      error: { message: "workflow cancelled; runId=" + report.runId, data: report } }), 10);
  });
  const result = requests.request("pinory/tool.call", {}, { timeout: source === "timeout" ? 20 : 1000, signal: abort.signal });
  if (source === "upstream") abort.abort();
  await assert.rejects(result, (error: any) => {
    assert.equal(error instanceof ExecutionTimeoutError, source === "timeout");
    assert.equal(error.name, source === "timeout" ? "ExecutionTimeoutError" : "AbortError");
    assert.equal(error.cancellationSource, source);
    assert.equal(error.cancellationAcknowledged, true);
    assert.equal(error.runId, report.runId);
    assert.equal(error.completedSteps, 13); assert.equal(error.totalSteps, 41);
    assert.match(error.message, /workflow cancelled/); return true;
  });
  assert.equal(sent.filter(value => value.method === "notifications/cancelled").length, 1);
  assert.equal(sent[1].params.cancellationSource, source);
  assert.equal(requests.size, 0);
});

test("Worker cancellation without an acknowledgement ends with an explicit unknown status", async () => {
  const requests = new BrowserWorkerRequests(() => {}), abort = new AbortController();
  const result = requests.request("call", {}, { signal: abort.signal });
  abort.abort();
  await assert.rejects(result, /运行状态未知.*未自动重试/);
  assert.equal(requests.size, 0);
});

test("Worker successful replies, send failures and disconnects release request resources", async () => {
  const sent: any[] = [], requests = new BrowserWorkerRequests(message => sent.push(message));
  const result = requests.request("call", {});
  requests.receive({ id: sent[0].id, result: { ok: true } });
  assert.deepEqual(await result, { ok: true }); assert.equal(requests.size, 0);
  const broken = new BrowserWorkerRequests(() => { throw new Error("broken pipe"); });
  await assert.rejects(broken.request("call", {}), /broken pipe/); assert.equal(broken.size, 0);
  const disconnected = requests.request("call", {});
  requests.disconnect(); await assert.rejects(disconnected, /已断开/); assert.equal(requests.size, 0);
});

test("Worker never treats a late successful action as a rollback", async () => {
  const sent: any[] = [], requests = new BrowserWorkerRequests(message => sent.push(message));
  const abort = new AbortController(), result = requests.request("call", {}, { signal: abort.signal });
  abort.abort(); requests.receive({ id: sent[0].id, result: { ok: true } });
  await assert.rejects(result, /动作可能已经完成.*不能视为已回滚/); assert.equal(requests.size, 0);
});
