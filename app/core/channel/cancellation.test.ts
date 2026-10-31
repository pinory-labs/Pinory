import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { ExecutionRunner } from "../security/runner.ts";
import { withSecurityContext } from "../security/context.ts";
import { writeProjectRuntimeSettings } from "../project-settings.ts";
import { clearSecurityRuntime } from "../security/runtime.ts";
import { runChannelReply, shutdownChannelReplyWorkers } from "./index.ts";

test("cancelling channel work waits for the managed child to exit and never starts a fallback model", { timeout: 20_000 }, async t => {
  const cwd = mkdtempSync(join(tmpdir(), "pinory-channel-cancel-")), marker = join(cwd, "started.json");
  writeProjectRuntimeSettings(cwd, { executionMode: "host-unrestricted", approvalMode: "trusted" });
  const controller = new AbortController();
  let completion: Promise<PromiseSettledResult<void>[]> | undefined;
  let starts = 0;
  const original = ExecutionRunner.prototype.start;
  t.mock.method(ExecutionRunner.prototype, "start", async function (this: ExecutionRunner, request: Parameters<typeof original>[0]) {
    starts++;
    // Keep real authorization, Runner and process cleanup. Replace only the
    // model worker's business code so this test cannot send paid requests.
    const source = `require('readline').createInterface({input:process.stdin}).on('line',()=>{
      const marker=${JSON.stringify(marker)},fs=require('fs');
      fs.writeFileSync(marker+'.tmp',JSON.stringify({pid:process.pid}));fs.renameSync(marker+'.tmp',marker);
    });setInterval(()=>{},1000);`;
    return original.call(this, { ...request, arguments: ["-e", source] });
  });
  try {
    const run = () => withSecurityContext({ projectDir: cwd, signal: controller.signal }, () => runChannelReply({
      cwd, channelId: "fixture", participantId: "one", prompt: "test", timeoutMs: 10_000,
      modelPatterns: ["fixture/primary", "fixture/fallback"]
    }));
    const rejected = assert.rejects(run(), /fixture cancellation/);
    const concurrentRejected = assert.rejects(run(), /fixture cancellation/);
    completion = Promise.allSettled([rejected, concurrentRejected]);
    const deadline = Date.now() + 10_000;
    while (!existsSync(marker)) { assert.ok(Date.now() < deadline, "child must receive the real request"); await delay(10); }
    const { pid } = JSON.parse(readFileSync(marker, "utf8"));
    controller.abort(new Error("fixture cancellation"));
    for (const result of await completion) if (result.status === "rejected") throw result.reason;
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    assert.equal(starts, 1);
  } finally {
    controller.abort(new Error("fixture cancellation"));
    await completion;
    shutdownChannelReplyWorkers(cwd); clearSecurityRuntime(cwd);
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
