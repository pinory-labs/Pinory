import type { AgentToolResult, ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { ISOLATED_PI_TOOL_FIELDS, isIsolatedPiEvent, piWireValue as wireValue, validatePiRuntimeDeclarations, type IsolatedPiCallbackResult, type IsolatedPiCommand,
  type IsolatedPiContext, type IsolatedPiContextOperation, type IsolatedPiEventDeclaration } from '../../../resources/extension-runtime/pi-runtime-contract.ts';
import { readSessionStatePort } from '../../../resources/extension-runtime/pi-session-state.ts';
import { ToolInputAdmission } from "../tool-input-admission.ts";

/** Only Pi declarations that can cross the process boundary as JSON. */
export type IsolatedPiTool = Pick<ToolDefinition, "name" | "label" | "description" | "parameters"> &
  Partial<Pick<ToolDefinition, "promptSnippet" | "promptGuidelines" | "constrainedSampling" | "renderShell" |
    "outputSchema" | "exposure" | "namespace" | "annotations" | "defaultActive" | "executionMode">>;

const supportedFields = new Set<string>([...ISOLATED_PI_TOOL_FIELDS, 'execute']);

/** Code and callbacks stay in the authorized extension process. */
export function createPiRuntimeWorker(reportUpdate: (callId: string, value: unknown) => void,
  contextOperation?: (callId: string, operation: IsolatedPiContextOperation, args: unknown[]) => Promise<unknown>) {
  const tools = new Map<string, ToolDefinition | undefined>();
  const admission = new ToolInputAdmission("Pi worker");
  const descriptors: IsolatedPiTool[] = [];
  const handlers = new Map<string, { declaration: IsolatedPiEventDeclaration; run: (event: any, ctx: any) => unknown }>();
  const commands = new Map<string, { declaration: IsolatedPiCommand; run: (args: string, ctx: any) => unknown }>();
  let registered = false, registering = false, nextHandler = 0;
  const declarationOnly = () => { if (!registering) throw new Error('Pi declarations must be registered by the extension factory'); };
  const unsupported = (label: string, target: object) => new Proxy(target, {
    get(value, property) {
      if (Object.hasOwn(value, property)) return value[property as keyof typeof value];
      if (typeof property === 'symbol') return undefined;
      throw new Error(label + ' is not supported across the isolation boundary: ' + property);
    }
  });
  function invocation(input: { callId: string; cwd: string; context?: IsolatedPiContext }, signal: AbortSignal) {
    const snapshot = input.context ?? {}, pending: Promise<unknown>[] = [];
    let active = true;
    const operation = (name: IsolatedPiContextOperation, args: unknown[]) => {
      if (!active) throw new Error('Pi callback context is no longer active');
      signal.throwIfAborted();
      if (!contextOperation) throw new Error('Pi context operation is unavailable: ' + name);
      const task = contextOperation(input.callId, name, wireValue(args, 'Pi context arguments'));
      // Native notify/setStatus return void; drain their actual RPC work before
      // releasing the host's request-bound authority. Always observe failures.
      if (name !== 'session.state') {
        pending.push(task); void task.catch(() => {});
      }
      return task;
    };
    const session = snapshot.session;
    const context = unsupported('Pi context', {
      cwd: input.cwd, hasUI: false, mode: snapshot.mode ?? 'print', signal,
      model: snapshot.model, thinkingLevel: snapshot.thinkingLevel,
      isIdle: () => snapshot.idle ?? false, isProjectTrusted: () => snapshot.trusted ?? false,
      hasPendingMessages: () => snapshot.pending ?? false, getContextUsage: () => snapshot.usage,
      sessionManager: unsupported('Pi session context', {
        getSessionId: () => { if (!session) throw new Error('Pi session context is unavailable'); return session.id; },
        getLeafId: () => { if (!session) throw new Error('Pi session context is unavailable'); return session.leafId; },
        getSessionName: () => session?.name,
      }),
      ui: unsupported('Pi UI context', {
        notify: (message: string, type?: 'info' | 'warning' | 'error') => { void operation('ui.notify', [message, type]); },
        setStatus: (key: string, text?: string) => { void operation('ui.setStatus', [key, text]); },
      }),
      waitForIdle: () => operation('waitForIdle', []),
      [readSessionStatePort]: (query: unknown) => operation('session.state', [query]),
    });
    return { context, update(value: unknown) {
      if (active && !signal.aborted) reportUpdate(input.callId, wireValue(value, 'Pi tool update'));
    }, async run<T>(run: () => Promise<T> | T): Promise<T> {
      let result: T;
      try { signal.throwIfAborted(); result = await run(); signal.throwIfAborted(); }
      catch (error) { active = false; await Promise.allSettled(pending); throw error; }
      active = false; await Promise.all(pending); signal.throwIfAborted(); return result;
    } };
  }
  const api = new Proxy({
    registerTool(tool: ToolDefinition) {
      declarationOnly();
      if (!tool || typeof tool.name !== "string" || !tool.name || typeof tool.execute !== "function") {
        throw new Error("Isolated Pi tool needs a name and an async execute callback");
      }
      if (tools.has(tool.name)) throw new Error("Duplicate isolated Pi tool: " + tool.name);
      if (tools.size >= 128) throw new Error('Excessive isolated Pi tool declarations');
      for (const field of Object.keys(tool)) {
        if (!supportedFields.has(field)) throw new Error("Pi tool field is not supported across the isolation boundary: " + field);
      }
      const { execute: _execute, ...metadata } = tool;
      const descriptor = wireValue(metadata, "Pi tool declaration") as IsolatedPiTool;
      if (!admission.accepts(descriptor.name, descriptor.parameters)) {
        // Count rejected declarations towards the same limit, without retaining an executable callback.
        tools.set(tool.name, undefined);
        return;
      }
      const managedDescriptor = {
        ...descriptor,
        exposure: descriptor.exposure === "hidden" ? "hidden" : "deferred",
        defaultActive: false
      } satisfies IsolatedPiTool;
      tools.set(tool.name, tool);
      descriptors.push(managedDescriptor);
    },
    on(event: unknown, run: (event: any, ctx: any) => unknown) {
      declarationOnly();
      if (!isIsolatedPiEvent(event)) throw new Error('Pi event is not supported across the isolation boundary: ' + String(event));
      if (typeof run !== 'function' || handlers.size >= 128) throw new Error('Invalid or excessive Pi event declarations');
      const id = String(++nextHandler);
      handlers.set(id, { declaration: { id, event }, run });
      return () => { handlers.delete(id); };
    },
    registerCommand(name: string, options: { description?: string; handler: (args: string, ctx: any) => unknown }) {
      declarationOnly();
      if (!/^[a-z][a-z0-9:_-]{0,63}$/i.test(name) || !options || typeof options.handler !== 'function'
        || commands.has(name) || commands.size >= 128) throw new Error('Invalid or duplicate Pi command');
      if (Object.keys(options).some(key => key !== 'description' && key !== 'handler')) throw new Error('Unsupported Pi command field');
      if (options.description !== undefined && (typeof options.description !== 'string' || options.description.length > 8192))
        throw new Error('Invalid Pi command description');
      commands.set(name, { declaration: wireValue({ name, description: options.description }, 'Pi command declaration'), run: options.handler });
    },
  }, {
    get(target, property) {
      if (Object.hasOwn(target, property)) return target[property as keyof typeof target];
      if (typeof property === "symbol") return undefined;
      throw new Error("Pi API is not supported across the isolation boundary: " + property);
    }
  }) as unknown as ExtensionAPI;

  return {
    async register(factories: Array<(api: ExtensionAPI) => void | Promise<void>>) {
      if (registered || registering) throw new Error('Pi runtime is already registered');
      registered = true; registering = true;
      try { for (const factory of factories) await factory(api); }
      finally { registering = false; }
      const result = { tools: descriptors, events: [...handlers.values()].map(value => value.declaration),
        commands: [...commands.values()].map(value => value.declaration) };
      validatePiRuntimeDeclarations(result);
      return result;
    },
    async execute(input: { callId: string; name: string; toolCallId: string; params: unknown; cwd: string; context?: IsolatedPiContext }, signal: AbortSignal): Promise<AgentToolResult<unknown>> {
      const tool = tools.get(input.name);
      if (!tool) throw new Error("Unknown isolated Pi tool: " + input.name);
      const call = invocation(input, signal);
      const result = await call.run(() => tool.execute(input.toolCallId, input.params as never, signal,
        call.update, call.context as never));
      return wireValue(result, "Pi tool result");
    },
    async event(input: { callId: string; id: string; event: any; cwd: string; context: IsolatedPiContext }, signal: AbortSignal): Promise<IsolatedPiCallbackResult> {
      const handler = handlers.get(input.id);
      if (!handler) return { active: false };
      if (input.event?.type !== handler.declaration.event) throw new Error('Pi event does not match its declaration');
      const call = invocation(input, signal);
      const result = await call.run(() => handler.run(input.event, call.context));
      return wireValue({ active: handlers.has(input.id), result,
        ...(input.event.type === 'before_agent_start' ? { sections: input.event.systemPromptOptions.sections } : {}) }, 'Pi event result');
    },
    async command(input: { callId: string; name: string; args: string; cwd: string; context: IsolatedPiContext }, signal: AbortSignal) {
      const command = commands.get(input.name);
      if (!command || typeof input.args !== 'string') throw new Error('Unknown isolated Pi command');
      const call = invocation(input, signal);
      await call.run(() => command.run(input.args, call.context));
    }
  };
}
