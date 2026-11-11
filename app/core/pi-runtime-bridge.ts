import { randomUUID } from "node:crypto";
import type { ExtensionAPI, ExtensionContext, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { ExtensionResource } from "./extension-discovery.ts";
import { resolveExtensionRuntimeEntry } from "./extension-assets.ts";
import { authorizeManagedExtensionWorker } from "./extension-managed-authorization.ts";
import { createExtensionServiceWorker } from "./extension-worker-host.ts";
import { captureSecurityContext, currentSecurityContext, withSecurityContext, type SecurityExecutionContext } from "./security/context.ts";
import { createExtensionAuthorizer } from './extension-authorization.ts';
import { currentProjectAgent } from './agent-context.ts';
import { agentDir } from './paths.ts';
import { PiRuntimeOwner } from './pi-runtime-owner.ts';
import { isIsolatedPiEvent, piWireValue, validatePiRuntimeDeclarations, type IsolatedPiCallbackResult, type IsolatedPiContext,
  type IsolatedPiEvent } from '../../resources/extension-runtime/pi-runtime-contract.ts';

/** Only native, subscribed callbacks carry their event payload, never per-token
 * projections or model-registry credentials. The Host API owns history reads. */
const historyEvents = new Set<IsolatedPiEvent>(['before_agent_start', 'context', 'agent_end', 'turn_end',
  'tool_call', 'tool_result', 'input', 'session_tree', 'session_compact']);
function contextSnapshot(ctx: ExtensionContext): IsolatedPiContext {
  const model = ctx.model;
  return { session: { id: ctx.sessionManager.getSessionId(), leafId: ctx.sessionManager.getLeafId(), name: ctx.sessionManager.getSessionName() },
    mode: ctx.mode, idle: ctx.isIdle(), pending: ctx.hasPendingMessages(), trusted: ctx.isProjectTrusted(),
    usage: ctx.getContextUsage(), thinkingLevel: ctx.thinkingLevel,
    ...(model ? { model: { id: model.id, name: model.name, provider: model.provider, api: model.api,
      reasoning: model.reasoning, input: model.input, contextWindow: model.contextWindow, maxTokens: model.maxTokens } } : {}) };
}
function nativeEvent(event: { type: string; [key: string]: unknown }) {
  // Session file paths are private host storage, not portable project paths.
  const { previousSessionFile: _previous, targetSessionFile: _target, ...value } = event;
  return piWireValue(value, 'Pi event');
}
function applySections(event: any, sections: Record<string, string> | undefined) {
  if (!sections || typeof sections !== 'object' || Array.isArray(sections)
    || Object.entries(sections).some(([key, value]) => ['__proto__', 'constructor', 'prototype'].includes(key) || typeof value !== 'string'))
    throw new Error('Invalid Pi prompt section result');
  const target = event.systemPromptOptions.sections;
  for (const key of Object.keys(target)) if (!Object.hasOwn(sections, key)) delete target[key];
  for (const [key, value] of Object.entries(sections)) Object.defineProperty(target, key, { value, enumerable: true, configurable: true, writable: true });
}

/** Pi owns dispatch, ordering and result aggregation. Package code stays in its Worker. */
export async function bindPackagePiRuntime(pi: ExtensionAPI, options: { cwd: string; resource: ExtensionResource; localModule: boolean; owner?: PiRuntimeOwner }): Promise<void> {
  const { cwd, resource } = options;
  const entries = resource.manifest.runtimeEntries.map(entry => resolveExtensionRuntimeEntry(resource.path, entry).entryPath);
  if (!entries.length) return;
  const binding = captureSecurityContext({ ...currentSecurityContext(), projectDir: cwd,
    agentId: currentSecurityContext()?.agentId ?? currentProjectAgent(cwd)?.agentId });
  const calls = new Map<string, { context: SecurityExecutionContext; native: ExtensionContext | ExtensionCommandContext; update?: (value: never) => void }>();
  const removers = new Set<() => void>();
  const owner = options.owner ?? new PiRuntimeOwner(), lifetime = new AbortController();
  let releaseOwner: (() => void) | undefined;
  let shutdownPromise: Promise<void> | undefined;
  const authorize = createExtensionAuthorizer({ cwd, agentDir, extensionId: resource.manifest.id,
    extensionKind: resource.kind, expectedPath: resource.path });
  const authorization = options.localModule ? undefined : await authorizeManagedExtensionWorker({ projectDir: cwd, packagePath: resource.path,
    extensionId: resource.manifest.id, extensionKind: resource.kind, context: captureSecurityContext({ projectDir: cwd, background: true }) });
  const worker = await createExtensionServiceWorker({ projectDir: cwd, pluginPath: resource.path,
    pluginId: resource.manifest.id, extensionKind: resource.kind, serviceId: "pi-runtime", entryPath: entries[0]!,
    piRuntimeEntries: entries, startName: "", localModule: options.localModule, authorization,
    requestContext(id) {
      const context = id && calls.get(id)?.context;
      if (!context) throw new Error("Pi callback request context is no longer active");
      return context;
    },
    onPiUpdate(id, update) {
      const call = calls.get(id);
      if (call && !call.context.signal?.aborted) call.update?.(update as never);
    },
    async onPiContext(id, operation, args) {
      const call = calls.get(id);
      if (!call) throw new Error('Pi callback request context is no longer active');
      call.context.signal?.throwIfAborted();
      if (operation === 'ui.notify' && args.length <= 2 && typeof args[0] === 'string' && args[0].length <= 8192
        && (args[1] == null || ['info','warning','error'].includes(String(args[1])))) {
        call.native.ui.notify(args[0], args[1] as 'info' | 'warning' | 'error' | undefined ?? undefined); return;
      }
      if (operation === 'ui.setStatus' && args.length <= 2 && typeof args[0] === 'string' && args[0].length <= 128
        && (args[1] == null || typeof args[1] === 'string' && args[1].length <= 8192)) {
        call.native.ui.setStatus(args[0], args[1] as string | undefined ?? undefined); return;
      }
      if (operation === 'waitForIdle' && args.length === 0 && 'waitForIdle' in call.native) return await call.native.waitForIdle();
      throw new Error('Pi context operation is unavailable or invalid: ' + operation);
    }
  });
  async function invoke<T>(method: string, value: object | (() => object), ctx: ExtensionContext, options: { history?: boolean; signal?: AbortSignal; shutdown?: boolean; update?: (value: never) => void } = {}): Promise<T> {
    const id = randomUUID(), parent = currentSecurityContext();
    const signal = options.shutdown ? owner.shutdownSignal
      : AbortSignal.any([owner.signal, lifetime.signal, ...(options.signal ? [options.signal] : [])]);
    const context = captureSecurityContext({ ...binding, ...parent, projectDir: cwd,
      agentId: parent?.agentId ?? binding.agentId, sessionId: ctx.sessionManager.getSessionId(), signal });
    return await withSecurityContext(context, async () => {
      context.signal?.throwIfAborted();
      if (options.history) {
        if (!context.agentId) throw new Error('Pi history callback requires a bound project Agent');
        await authorize({ projectDir: cwd, source: resource.kind, capability: 'agent-invoke',
          operation: 'sessions.history', resource: context.agentId, sessionId: context.sessionId, signal });
      }
      context.signal?.throwIfAborted();
      calls.set(id, { context, native: ctx, update: options.update });
      try { return await worker.rpc.call(method, { ...(typeof value === 'function' ? value() : value), callId: id, context: contextSnapshot(ctx) }, { signal }); }
      finally { calls.delete(id); }
    });
  }
  const removeCallbacks = () => {
    const failures: unknown[] = [];
    for (const remove of removers) { try { remove(); } catch (error) { failures.push(error); } }
    removers.clear();
    if (failures.length) throw new AggregateError(failures, 'Failed to remove Pi callbacks');
  };
  const shutdown = (): Promise<void> => shutdownPromise ??= (async () => {
    lifetime.abort(new Error('Pi runtime is shutting down'));
    try { removeCallbacks(); }
    finally {
      calls.clear();
      try { await worker.stop('shutdown', { signal: owner.shutdownSignal }); }
      finally { releaseOwner?.(); }
    }
  })();
  try {
    releaseOwner = owner.own(shutdown);
    const started = await worker.start();
    if (!started || !Array.isArray(started.tools)) throw new Error("Isolated Pi runtime did not return tool declarations");
    validatePiRuntimeDeclarations(started);
    // Pi still owns callback order; this first hook only starts the host deadline.
    removers.add(pi.on('session_shutdown', () => owner.beginShutdown()));
    for (const descriptor of started.tools) pi.registerTool({ ...descriptor,
      async execute(toolCallId, params, signal, onUpdate, ctx) {
        return await invoke('pi.execute', { name: descriptor.name, toolCallId, params }, ctx, { signal, update: onUpdate });
      }
    });
    const on = pi.on as (event: IsolatedPiEvent, handler: (event: any, ctx: ExtensionContext) => Promise<unknown>) => () => void;
    for (const declaration of started.events ?? []) {
      if (!isIsolatedPiEvent(declaration.event) || typeof declaration.id !== 'string') throw new Error('Invalid Pi event declaration');
      const remove = on.call(pi, declaration.event, async (event, ctx) => {
        const result = await invoke<IsolatedPiCallbackResult>('pi.event', () => ({ id: declaration.id, event: nativeEvent(event) }), ctx,
          { history: historyEvents.has(declaration.event), signal: ctx.signal, shutdown: declaration.event === 'session_shutdown' });
        if (!result.active) { remove(); removers.delete(remove); }
        if (declaration.event === 'before_agent_start' && result.sections !== undefined) applySections(event, result.sections);
        return result.result;
      });
      removers.add(remove);
    }
    for (const declaration of started.commands ?? []) pi.registerCommand(declaration.name, { description: declaration.description,
      handler: async (args, ctx) => { await invoke('pi.command', { name: declaration.name, args }, ctx, { signal: ctx.signal }); } });
    const stop = pi.on('session_shutdown', shutdown);
    removers.add(stop);
  } catch (error) {
    try { await shutdown(); }
    catch (cleanupError) { throw new AggregateError([error, cleanupError], 'Pi runtime startup and cleanup failed'); }
    throw error;
  }
}
