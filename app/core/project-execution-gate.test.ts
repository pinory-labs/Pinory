import assert from "node:assert/strict";
import test from "node:test";
import { beginProjectTransition, installAgentToolTaskGate, runProjectTask, transitionProjectContainer, waitForProjectPreparation } from "./project-execution-gate.ts";
import { setProjectDeadline } from "./project-execution-gate.ts";

test("hosting expiry blocks nested and queued work but remains renewable",async()=>{
  const project="project-hosting-fixture";
  await runProjectTask(project,async()=>{
    setProjectDeadline(project,0);
    await assert.rejects(runProjectTask(project,async()=>{}),/使用期/);
  });
  await assert.rejects(runProjectTask(project,async()=>{}),/使用期/);
  setProjectDeadline(project,Date.now()+60000);
  assert.equal(await runProjectTask(project,async()=>1),1);
  const transition=beginProjectTransition(project);
  const queued=runProjectTask(project,async()=>2);
  setProjectDeadline(project,0);
  transition.release();
  await assert.rejects(queued,/使用期/);
});

const delay = () => new Promise(resolve => setImmediate(resolve));

test("concurrent startup waiters do not deadlock the transition that prepares their worker", { timeout: 2000 }, async () => {
  const project = "project-shared-preparation";
  let start!: () => void;
  const startup = new Promise<void>(resolve => { start = resolve; }).then(async () => {
    await runProjectTask(project, async () => {
      await transitionProjectContainer(project, async () => { generation = 2; });
    });
    return generation;
  });
  let generation = 1;
  const requests = [1, 2, 3].map(() => runProjectTask(project, async () => await waitForProjectPreparation(project, startup)));
  await delay();
  start();
  assert.deepEqual(await Promise.all(requests), [2, 2, 2]);
  const transition = beginProjectTransition(project);
  await transition.ready;
  transition.release();
});

test("every Agent tool shares the project transition barrier and tasks queued behind it use the new generation", async () => {
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>(resolve => { releaseFirst = resolve; });
  let generation = 1;
  const started: number[] = [];
  const tool = { name: "fixture", async execute(..._args: any[]) { started.push(generation); if (generation === 1) await firstGate; return generation; } };
  const agent: { beforeToolCall?: (context: any, signal?: AbortSignal) => Promise<any> } = {};
  installAgentToolTaskGate(agent, "project-gate-fixture");
  const context = { toolCall: { name: "fixture" }, context: { tools: [tool] } };

  await agent.beforeToolCall!(context);
  const first = tool.execute("first", {}, undefined);
  await delay();
  assert.deepEqual(started, [1]);

  const transition = beginProjectTransition("project-gate-fixture");
  let transitionReady = false;
  void transition.ready.then(() => { transitionReady = true; });
  await agent.beforeToolCall!(context);
  let secondFinished = false;
  const second = tool.execute("second", {}, undefined).then(value => { secondFinished = true; return value; });
  await delay();
  assert.equal(transitionReady, false);
  assert.deepEqual(started, [1]);

  releaseFirst();
  await first;
  await transition.ready;
  assert.equal(secondFinished, false, "new tasks stay queued until the configuration transition releases the barrier");
  generation = 2;
  transition.release();
  assert.equal(await second, 2);
  assert.deepEqual(started, [1, 2]);
});

test("nested project work inherits its parent task and an aborted queued task leaves no lease behind", async () => {
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>(resolve => { releaseFirst = resolve; });
  const tool = { name: "fixture", async execute(_id: string, _args: unknown, signal?: AbortSignal) {
    if (_id === "first") {
      await runProjectTask("project-gate-nested", async () => { await firstGate; });
    }
    signal?.throwIfAborted();
    return "done";
  } };
  const agent: { beforeToolCall?: (context: any, signal?: AbortSignal) => Promise<any> } = {};
  installAgentToolTaskGate(agent, "project-gate-nested");
  const context = { toolCall: { name: "fixture" }, context: { tools: [tool] } };
  await agent.beforeToolCall!(context);
  const first = tool.execute("first", {}, undefined);
  await delay();
  const transition = beginProjectTransition("project-gate-nested");
  const controller = new AbortController();
  await agent.beforeToolCall!(context, controller.signal);
  const queued = tool.execute("queued", {}, controller.signal);
  controller.abort(new Error("cancel queued task"));
  await assert.rejects(queued, /cancel queued task/);
  releaseFirst();
  await first;
  await transition.ready;
  transition.release();

  const final = tool.execute("final", {}, undefined);
  assert.equal(await final, "done");
});

test("a boundary change suspends its own task while draining earlier project work", async () => {
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>(resolve => { releaseFirst = resolve; });
  const project = "project-gate-boundary-transition";
  const first = runProjectTask(project, async () => await firstGate);
  await delay();

  let applied = false;
  let secondStarted = false;
  const second = runProjectTask(project, async () => {
    secondStarted = true;
    await transitionProjectContainer(project, async () => { applied = true; });
  });
  await delay();
  assert.equal(applied, false);

  releaseFirst();
  await Promise.all([first, second]);
  assert.equal(secondStarted, true);
  assert.equal(applied, true);
});
