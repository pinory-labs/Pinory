import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { bindPackagePiRuntime } from "./pi-runtime-bridge.ts";
import { findExtensionResource } from "./extension-index.ts";
import { agentDir } from "./paths.ts";
import { writeProjectRuntimeSettings } from "./project-settings.ts";
import { clearSecurityRuntime } from "./security/runtime.ts";
import { getRunnerCapabilities } from "./security/runner.ts";
import { projectContainers } from "./security/sandbox/project-containers.ts";
import { flushSecurityAuditLogs } from "./security/audit.ts";
import { addProject, deleteProject } from './project-store.ts';
import { defaultProjectAgentId } from './project-agents.ts';
import { withProjectAgent } from './agent-context.ts';
import { setSourcePermission } from './security/permission-settings.ts';

const image = process.env.PINORY_TEST_SUPERVISOR_IMAGE?.trim();
if (image) process.env.PINORY_CONTAINER_IMAGE = image;
const available = getRunnerCapabilities().some(item => item.backend === "container" && item.available);

for (const mode of ["host-unrestricted", "project-isolated"] as const) test(`third-party Pi tool executes in its project Worker (${mode})`, {
  skip: mode === "project-isolated" && (!image || !available)
    ? "Set PINORY_TEST_SUPERVISOR_IMAGE and configure a container runtime" : false,
  timeout: 180_000
}, async t => {
  const project = mkdtempSync(join(tmpdir(), "pinory-isolated-pi-"));
  const registered = addProject(project), agentId = defaultProjectAgentId(project);
  const packagePath = join(project, ".pi", "extensions", "pi-bridge-fixture");
  mkdirSync(packagePath, { recursive: true });
  writeProjectRuntimeSettings(project, { executionMode: mode, approvalMode: "trusted" });
  setSourcePermission(project, { kind: 'plugin', id: 'pi-bridge-fixture' }, 'agent-use', 'allow');
  writeFileSync(join(project, ".pi", "settings.json"), JSON.stringify({ plugins: { entries: { "pi-bridge-fixture": { enabled: true } } } }));
  writeFileSync(join(project, "sample.txt"), "project-only-data");
  writeFileSync(join(packagePath, "plugin.json"), JSON.stringify({ id: "pi-bridge-fixture", name: "Pi bridge fixture", runtimeEntries: ["./index.mjs"] }));
  writeFileSync(join(packagePath, "index.mjs"), [
    "import { readFileSync } from 'node:fs';",
    "import { join } from 'node:path';",
    "export default function(pi) { pi.registerTool({ name: 'isolated_echo', label: 'Echo', description: 'Isolated echo',",
    "parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },",
    "async execute(_id, params, signal, onUpdate, ctx) { signal.throwIfAborted();",
    "const api = globalThis.__pinoryExtensionHostApi.get({ extensionId: 'pi-bridge-fixture' });",
    "const capabilities = await api.capabilities();",
    "const identity = await api.runtime.context();",
    "onUpdate({ content: [{ type: 'text', text: 'started' }], details: {} });",
    "return { content: [{ type: 'text', text: params.text + ':' + readFileSync(join(ctx.cwd, 'sample.txt'), 'utf8') }],",
    "details: { cwd: ctx.cwd, platform: process.platform, hostApi: Boolean(capabilities), identity } };",
    "} });",
    "pi.on('session_start', (event, ctx) => { if ('previousSessionFile' in event) throw new Error('private path leaked'); ctx.ui.notify('session:' + ctx.sessionManager.getSessionId()); });",
    "const remove = pi.on('before_agent_start', (event) => { event.systemPromptOptions.sections.worker = 'stable-section'; remove(); return { message: { customType: 'fixture', content: 'from worker', display: false } }; });",
    "pi.on('context', event => ({ messages: event.messages }));",
    "pi.registerCommand('fixture', { description: 'Fixture', async handler(args, ctx) { await ctx.waitForIdle(); ctx.ui.setStatus('fixture', args + ':' + ctx.cwd); } });",
    "}"
  ].join(String.fromCharCode(10)));
  t.after(async () => {
    try { if (mode === "project-isolated") await projectContainers.removeProject(project); await flushSecurityAuditLogs(); }
    finally { clearSecurityRuntime(project); deleteProject(registered.id, 'keepData'); rmSync(project, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
  });
  const resource = findExtensionResource({ cwd: project, agentDir, kind: "plugin", id: "pi-bridge-fixture" });
  assert.ok(resource?.enabled && !resource.error, resource?.error ?? "fixture unavailable");
  let tool: ToolDefinition | undefined;
  const handlers = new Map<string, Set<(event: any, ctx: any) => any>>(), commands = new Map<string, any>(), notices: unknown[] = [];
  const ctx = { cwd: project, mode: 'rpc', signal: undefined, model: undefined,
    sessionManager: { getSessionId: () => 'test-session', getLeafId: () => 'leaf', getSessionName: () => 'Fixture' },
    isIdle: () => true, hasPendingMessages: () => false, isProjectTrusted: () => true, getContextUsage: () => undefined,
    ui: { notify: (...args: unknown[]) => notices.push(['notify', ...args]), setStatus: (...args: unknown[]) => notices.push(['status', ...args]) },
    waitForIdle: async () => { notices.push('idle'); } };
  const emit = async (type: string, event: object = { type }) => {
    const results = [];
    for (const handler of [...(handlers.get(type) ?? [])]) results.push(await handler(event, ctx));
    return results;
  };
  const pi = {
    registerTool(value: ToolDefinition) { tool = value; },
    on(event: string, handler: (event: any, ctx: any) => any) {
      const set = handlers.get(event) ?? new Set(); handlers.set(event, set); set.add(handler); return () => { set.delete(handler); };
    },
    registerCommand(name: string, value: unknown) { commands.set(name, value); }
  } as unknown as ExtensionAPI;
  try {
    await withProjectAgent({ projectDir: project, projectId: registered.id, agentId },
      () => bindPackagePiRuntime(pi, { cwd: project, resource, localModule: mode === "host-unrestricted" }));
    assert.equal(tool?.name, "isolated_echo");
    const updates: unknown[] = [];
    const result = await tool!.execute("call-1", { text: "hello" } as never, new AbortController().signal,
      update => updates.push(update), ctx as never);
    assert.equal(result.content[0]?.type, "text");
    assert.equal((result.content[0] as { text: string }).text, "hello:project-only-data");
    assert.deepEqual(result.details, { cwd: mode === "project-isolated" ? "/workspace" : project,
      platform: mode === "project-isolated" ? "linux" : process.platform, hostApi: true,
      identity: { projectId: registered.id, agentId, sessionId: 'test-session' } });
    assert.equal((updates[0] as { content: Array<{ text: string }> })?.content[0]?.text, "started");
    await emit('session_start', { type: 'session_start', reason: 'resume', previousSessionFile: 'private-host-session' });
    assert.deepEqual(notices[0], ['notify', 'session:test-session', undefined]);
    const before = { type: 'before_agent_start', systemPromptOptions: { sections: {} } };
    assert.deepEqual((await emit('before_agent_start', before))[0], { message: { customType: 'fixture', content: 'from worker', display: false } });
    assert.deepEqual(before.systemPromptOptions.sections, { worker: 'stable-section' });
    // The native subscription is retired on the next dispatch without trying
    // to apply a prompt-section response from an already removed callback.
    assert.deepEqual(await emit('before_agent_start', { type: 'before_agent_start', systemPromptOptions: { sections: {} } }), []);
    await commands.get('fixture').handler('ready', ctx);
    assert.deepEqual(notices.slice(1), ['idle', ['status', 'fixture', 'ready:' + (mode === 'project-isolated' ? '/workspace' : project)]]);
    setSourcePermission(project, { kind: 'plugin', id: 'pi-bridge-fixture' }, 'agent-use', 'deny');
    const denied = { type: 'context', get messages() { throw new Error('denied event was serialized'); } };
    await assert.rejects(emit('context', denied), error => {
      assert.doesNotMatch(String(error), /was serialized/); return true;
    });
  } finally { await emit('session_shutdown', { type: 'session_shutdown', reason: 'quit' }); }
  assert.ok([...handlers.values()].every(set => set.size === 0));
});
