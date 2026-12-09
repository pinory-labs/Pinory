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
import { validatePiRuntimeDeclarations } from "../../resources/extension-runtime/pi-runtime-contract.ts";
import { bindPiRuntimeDeclarations, contextSnapshot } from "./pi-runtime-declarations.ts";
import { invokePiContextOperation } from "./pi-runtime-context.ts";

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
      return invokePiContextOperation(call.native, operation, args, { ui: true, signal: call.context.signal,
        async authorizeSession() {
          const { context } = call;
          if (!context.agentId) throw new Error("Pi session state requires a bound project Agent");
          await authorize({ projectDir: cwd, source: resource.kind, capability: "agent-invoke",
            operation: "sessions.history", resource: context.agentId, sessionId: context.sessionId, signal: context.signal });
        },
      });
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
    bindPiRuntimeDeclarations(pi, { ...started, tools: started.tools }, invoke, removers);
    const stop = pi.on('session_shutdown', shutdown);
    removers.add(stop);
  } catch (error) {
    try { await shutdown(); }
    catch (cleanupError) { throw new AggregateError([error, cleanupError], 'Pi runtime startup and cleanup failed'); }
    throw error;
  }
}
