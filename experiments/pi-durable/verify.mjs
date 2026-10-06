import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall, Type } from "@earendil-works/pi-ai";
import { createRegistry, defineExtension, defineTool, Harness } from "@earendil-works/pi-durable";
import { openNodeJsonlStorage } from "@earendil-works/pi-durable/storage/jsonl/node";

const context = BACKGROUND_CONTEXT;
const [, , phase, scenario, directory] = process.argv;
if (phase === "worker") await runWorker(scenario, directory);
else await verify();

async function open(directory, scenario, recovering = false) {
  const faux = fauxProvider({ provider: "durable-fixture", api: "durable-fixture-api", models: [{ id: "local" }] });
  const models = createModels();
  models.setProvider(faux.provider);
  const registry = createRegistry();
  let cancellationObserved = false;
  const tool = defineTool({ name: "fixture_step", description: "Local experiment step", parameters: Type.Object({}),
    replay: scenario === "unsafe" ? "unsafe" : "safe",
    async execute(_args, api, callContext) {
      appendFileSync(join(directory, "attempts.txt"), "attempt\n");
      await api.details({ stage: "entered" }, callContext);
      if (!recovering) {
        process.send?.({ type: "entered" });
        if (scenario === "cancel") {
          const signal = callContext.abortSignal;
          assert.ok(signal);
          await new Promise((_resolve, reject) => {
            const cancel = () => { cancellationObserved = true; reject(new Error("fixture cancelled")); };
            if (signal.aborted) cancel();
            else signal.addEventListener("abort", cancel, { once: true });
          });
        } else await new Promise(() => {});
      }
      return { content: [{ type: "text", text: "recovered safe step" }], details: { stage: "done" } };
    } });
  if (scenario !== "missing" || !recovering) registry.install(defineExtension({ name: "fixture", tools: [tool] }));
  faux.setResponses(recovering ? [fauxAssistantMessage("recovered answer")] : [
    fauxAssistantMessage(fauxToolCall("fixture_step", {}, { id: "fixed-call" }), { stopReason: "toolUse" }), fauxAssistantMessage("completed")
  ]);
  const harness = await Harness.open(await openNodeJsonlStorage(join(directory, "storage"), context),
    { models, registry, settings: { retry: { maxRetries: 0 } } }, context);
  const root = await harness.root(context, { agent: { model: { provider: "durable-fixture", modelId: "local" } } });
  return { harness, root, faux, wasCancelled: () => cancellationObserved };
}

async function runWorker(scenario, directory) {
  const { harness, root, wasCancelled } = await open(directory, scenario);
  await root.submit({ type: "write", requestId: "origin", entry: { kind: "pinory.experiment-origin",
    data: { sourceSessionId: "fixture-session", projectId: "fixture-project", schemaVersion: 1 } } }, context);
  const submission = await root.submit({ type: "input", content: "run local step", requestId: "fixed-input" }, context);
  writeFileSync(join(directory, "submission.txt"), String(submission.id));
  if (scenario === "cancel") {
    process.on("message", async message => {
      if (message?.type !== "cancel") return;
      await root.abort(context);
      const status = await submission.wait(context);
      const inspection = await harness.inspect(context);
      assert.equal(wasCancelled(), true);
      assert.equal(status.status, "unanswered");
      process.send?.({ type: "cancelled", status: status.status, inspection });
      await harness.close(context);
      process.disconnect();
    });
  } else {
    const settled = await submission.wait(context);
    throw new Error(`Expected an in-flight tool: ${JSON.stringify({ settled, history: await root.entries({}, 20, undefined, context) })}`);
  }
}

async function verify() {
  const home = mkdtempSync(join(tmpdir(), "pinory-durable-"));
  const results = [];
  try {
    for (const scenario of ["safe", "unsafe", "missing", "cancel"]) {
      const directory = join(home, scenario);
      const { mkdirSync } = await import("node:fs");
      mkdirSync(directory);
      const child = fork(fileURLToPath(import.meta.url), ["worker", scenario, directory], {
        execArgv: [], windowsHide: true, stdio: ["ignore", "pipe", "pipe", "ipc"]
      });
      let output = "";
      child.stdout.on("data", chunk => output += chunk);
      child.stderr.on("data", chunk => output += chunk);
      const exited = new Promise(resolve => child.once("exit", (code, signal) => resolve({ code, signal })));
      const timer = setTimeout(() => child.kill(), 30_000);
      try {
        const message = await new Promise((resolve, reject) => {
          child.on("message", value => { if (value?.type === "entered") resolve(value); });
          child.once("exit", () => reject(new Error(`Worker exited before step: ${output}`)));
          child.once("error", reject);
        });
        assert.equal(message.type, "entered");
        if (scenario === "cancel") {
          const cancelled = new Promise((resolve, reject) => {
            child.on("message", value => { if (value?.type === "cancelled") resolve(value); });
            child.once("exit", () => reject(new Error(`Cancel worker exited early: ${output}`)));
          });
          child.send({ type: "cancel" });
          await cancelled;
          assert.equal((await exited).code, 0);
          results.push({ scenario, cancellationPropagated: true });
          continue;
        }
        child.kill();
        await exited;
        const { harness, root, faux } = await open(directory, scenario, true);
        try {
          const submissionId = Number(readFileSync(join(directory, "submission.txt"), "utf8"));
          const again = await root.submit({ type: "input", content: "run local step", requestId: "fixed-input" }, context);
          assert.equal(again.id, submissionId);
          const status = await again.wait(context);
          assert.equal(status.status, "done");
          const history = (await root.entries({}, 100, undefined, context)).items;
          const text = JSON.stringify(history);
          assert.match(text, /fixture-session/);
          assert.match(text, /fixture-project/);
          const attempts = readFileSync(join(directory, "attempts.txt"), "utf8").trim().split("\n").length;
          assert.equal(attempts, scenario === "safe" ? 2 : 1);
          assert.match(text, scenario === "safe" ? /recovered safe step/ : /interrupted|not found|not available|unknown tool/i);
          assert.equal(faux.state.callCount, 1);
          results.push({ scenario, requestDeduplicated: true, attempts, recoveryModelCalls: faux.state.callCount,
            usage: await harness.usage(context), sourcePreserved: true });
        } finally { await harness.close(context); }
      } finally {
        clearTimeout(timer);
        if (child.exitCode === null && child.signalCode === null) { child.kill(); await exited; }
      }
    }
    const report = { piVersion: "1.0.0", storage: "JSONL", paidRequests: 0, results };
    const target = process.argv[2];
    if (target) writeFileSync(target, JSON.stringify(report, null, 2) + "\n");
    console.log(JSON.stringify(report, null, 2));
  } finally { rmSync(home, { recursive: true, force: true }); }
}
