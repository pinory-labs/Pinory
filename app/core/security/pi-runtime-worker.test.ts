import assert from "node:assert/strict";
import test from "node:test";
import { Type } from "typebox";
import { createPiRuntimeWorker } from "./pi-runtime-worker.ts";
import { bindPiRuntimeDeclarations } from "../pi-runtime-declarations.ts";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";

test("the Pi worker and host independently exclude inconsistent tool parameters without losing siblings", async () => {
  const runtime = createPiRuntimeWorker(() => {});
  const invalid = { type: "object", required: ["title"], properties: {}, additionalProperties: false };
  const started = await runtime.register([pi => {
    for (const [name, parameters] of Object.entries({ good: Type.Object({}), bad: invalid, missing: null })) {
      pi.registerTool({ name, label: name, description: name, parameters: parameters as ToolDefinition["parameters"],
        async execute() { return { content: [], details: {} }; } });
    }
  }]);
  assert.deepEqual(started.tools.map(tool => tool.name), ["good"]);
  await assert.rejects(runtime.execute({ name: "bad", callId: "1", toolCallId: "1", cwd: "/", params: {} },
    new AbortController().signal), /Unknown isolated Pi tool/);
  const names: string[] = [];
  const pi = { registerTool: (tool: ToolDefinition) => names.push(tool.name) } as unknown as ExtensionAPI;
  started.tools.unshift({ ...started.tools[0]!, name: "bad_from_worker", parameters: invalid });
  bindPiRuntimeDeclarations(pi, started, async () => { throw new Error("unused"); });
  assert.deepEqual(names, ["good"]);
  assert.throws(() => bindPiRuntimeDeclarations(pi, { tools: [started.tools[0]!, started.tools[0]!] },
    async () => { throw new Error("unused"); }), /duplicate/);
});

test("isolated Pi worker registers JSON tool metadata and executes with project cwd", async () => {
  const updates: Array<{ id: string; value: unknown }> = [];
  const runtime = createPiRuntimeWorker((id, value) => updates.push({ id, value }));
  const { tools } = await runtime.register([pi => {
    pi.registerTool({ name: "fixture_echo", label: "Echo", description: "Echo input",
      parameters: Type.Object({ text: Type.String() }),
      async execute(_toolCallId, params, signal, onUpdate, ctx) {
        signal?.throwIfAborted();
        onUpdate?.({ content: [{ type: "text", text: "working" }], details: {} });
        return { content: [{ type: "text", text: params.text + "@" + ctx.cwd }], details: {} };
      } });
  }]);
  assert.equal(tools.length, 1);
  assert.equal((tools[0]?.parameters as { type?: string }).type, "object");
  const result = await runtime.execute({ callId: "call-1", name: "fixture_echo", toolCallId: "pi-1",
    params: { text: "hello" }, cwd: "/workspace" }, new AbortController().signal);
  assert.equal(result.content[0]?.type, "text");
  assert.equal((result.content[0] as { text: string }).text, "hello@/workspace");
  assert.deepEqual(updates, [{ id: "call-1", value: { content: [{ type: "text", text: "working" }], details: {} } }]);
});

test("isolated Pi worker rejects APIs and callbacks that cannot cross the boundary", async () => {
  await assert.rejects(createPiRuntimeWorker(() => {}).register([pi => { pi.on("provider_stream_event", async () => {}); }]), /not supported across the isolation boundary/);
  await assert.rejects(createPiRuntimeWorker(() => {}).register([pi => { pi.registerTool({ name: "bad", label: "Bad", description: "Bad",
    parameters: Type.Object({}), prepareArguments: () => ({}), async execute() { return { content: [], details: {} }; } }); }]),
  /field is not supported/);
});

test('isolated Pi declarations retain native order, unsubscribe and prompt section mutation', async () => {
  const runtime = createPiRuntimeWorker(() => {}), calls: string[] = [];
  const { events } = await runtime.register([pi => {
    pi.on('before_agent_start', event => { calls.push('first'); event.systemPromptOptions.sections.fixture = 'stable';
      return { message: { customType: 'fixture', content: 'context', display: false } }; });
    const remove = pi.on('before_agent_start', () => { calls.push('removed'); }); remove();
    const once = pi.on('before_agent_start', () => { calls.push('once'); once(); });
  }]);
  assert.equal(events.length, 2);
  const input = { callId: 'event', cwd: '/workspace', context: {},
    event: { type: 'before_agent_start', systemPromptOptions: { sections: {} } } };
  const first = await runtime.event({ ...input, id: events[0]!.id }, new AbortController().signal);
  assert.deepEqual(first.sections, { fixture: 'stable' });
  assert.deepEqual(first.result, { message: { customType: 'fixture', content: 'context', display: false } });
  const once = await runtime.event({ ...input, id: events[1]!.id }, new AbortController().signal);
  assert.equal(once.active, false);
  assert.deepEqual(await runtime.event({ ...input, id: events[1]!.id }, new AbortController().signal), { active: false });
  assert.deepEqual(calls, ['first', 'once']);
  await assert.rejects(runtime.event({ ...input, id: events[0]!.id, event: { type: 'context' } }, new AbortController().signal), /does not match/);
});

test('isolated commands drain native void UI operations and expire their authority', async () => {
  let done!: () => void, context: any;
  const gate = new Promise<void>(resolve => { done = resolve; }), operations: unknown[] = [];
  const runtime = createPiRuntimeWorker(() => {}, async (id, operation, args) => {
    operations.push({ id, operation, args }); await gate;
  });
  const { commands } = await runtime.register([pi => {
    pi.registerCommand('fixture', { description: 'Fixture', async handler(args, ctx) {
      context = ctx; ctx.ui.notify(args, 'info'); ctx.ui.setStatus('fixture', undefined); await ctx.waitForIdle();
    } });
  }]);
  assert.deepEqual(commands, [{ name: 'fixture', description: 'Fixture' }]);
  let settled = false;
  const call = runtime.command({ callId: 'command', name: 'fixture', args: 'hello', cwd: '/workspace',
    context: { session: { id: 'session', leafId: 'leaf', name: 'name' }, mode: 'rpc' } }, new AbortController().signal).then(() => { settled = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false);
  assert.equal(context.sessionManager.getSessionId(), 'session');
  assert.equal(context.sessionManager.getLeafId(), 'leaf');
  assert.equal(context.hasUI, false);
  assert.throws(() => context.sessionManager.getBranch(), /not supported/);
  assert.throws(() => context.modelRegistry, /not supported/);
  done(); await call;
  assert.deepEqual(operations, [
    { id: 'command', operation: 'ui.notify', args: ['hello', 'info'] },
    { id: 'command', operation: 'ui.setStatus', args: ['fixture', null] },
    { id: 'command', operation: 'waitForIdle', args: [] }
  ]);
  assert.throws(() => context.ui.notify('too late'), /no longer active/);
});

test('isolated UI failures are observed and cancelled callbacks do not retain authority', async () => {
  const runtime = createPiRuntimeWorker(() => {}, async () => { throw new Error('UI failed'); });
  await runtime.register([pi => pi.registerCommand('fail', { async handler(_args, ctx) { ctx.ui.notify('hello'); } })]);
  await assert.rejects(runtime.command({ callId: 'failed', name: 'fail', args: '', cwd: '.', context: {} }, new AbortController().signal), /UI failed/);
  const controller = new AbortController(); controller.abort(new Error('cancelled before callback'));
  await assert.rejects(runtime.command({ callId: 'aborted', name: 'fail', args: '', cwd: '.', context: {} }, controller.signal), /cancelled before callback/);
});

test('isolated callbacks stop forwarding updates after completion and cancellation', async () => {
  const updates: unknown[] = []; let saved: any;
  const runtime = createPiRuntimeWorker((_id, update) => { updates.push(update); });
  await runtime.register([pi => pi.registerTool({ name: 'fixture', label: 'Fixture', description: 'Fixture', parameters: Type.Object({}),
    async execute(_id, _args, _signal, onUpdate) { saved = onUpdate; onUpdate?.({ content: [], details: {} }); return { content: [], details: {} }; } })]);
  await runtime.execute({ callId: 'tool', name: 'fixture', toolCallId: 'tool', params: {}, cwd: '.' }, new AbortController().signal);
  saved({ content: [], details: {} }); assert.equal(updates.length, 1);
});

test('isolated registration is factory-only, single-use and rejects non-JSON results', async () => {
  let api: any;
  const runtime = createPiRuntimeWorker(() => {});
  const { events } = await runtime.register([pi => { api = pi; pi.on('context', () => ({ messages: [() => {}] } as never)); }]);
  assert.throws(() => api.on('agent_start', () => {}), /factory/);
  await assert.rejects(runtime.register([]), /already registered/);
  await assert.rejects(runtime.event({ callId: 'event', id: events[0]!.id, event: { type: 'context' }, cwd: '.', context: {} }, new AbortController().signal), /JSON-serializable/);
  for (const field of ['registerProvider', 'sendUserMessage', 'exec', 'registerMessageRenderer']) assert.throws(() => api[field], /not supported/);
});

test('cancellation during a callback prevents later native context operations', async () => {
  let entered!: () => void, release!: () => void, context: any;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const operations: unknown[] = [], runtime = createPiRuntimeWorker(() => {}, async (...args) => { operations.push(args); });
  const { events } = await runtime.register([pi => { pi.on('agent_start', async (_event, ctx) => {
    context = ctx; entered(); await gate; ctx.ui.notify('must not forward');
  }); }]);
  const controller = new AbortController();
  const pending = runtime.event({ callId: 'cancel', id: events[0]!.id, event: { type: 'agent_start' }, cwd: '.', context: {} }, controller.signal);
  await ready; controller.abort(new Error('cancelled in flight')); release();
  await assert.rejects(pending, /cancelled in flight/);
  assert.deepEqual(operations, []);
  assert.throws(() => context.ui.notify('late'), /no longer active/);
});
