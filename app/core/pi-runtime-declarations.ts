import type { ExtensionAPI, ExtensionContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { ToolInputAdmission } from "./tool-input-admission.ts";
import { isIsolatedPiEvent, piWireValue, validatePiRuntimeDeclarations, type IsolatedPiCallbackResult, type IsolatedPiContext,
  type IsolatedPiEvent } from '../../resources/extension-runtime/pi-runtime-contract.ts';
/** Only native, subscribed callbacks carry their event payload, never per-token
 * projections or model-registry credentials. The Host API owns history reads. */
const historyEvents = new Set<IsolatedPiEvent>(['before_agent_start', 'context', 'agent_end', 'turn_end',
  'tool_call', 'tool_result', 'input', 'session_tree', 'session_compact']);
export function contextSnapshot(ctx: ExtensionContext): IsolatedPiContext {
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

/** Both execution profiles bind the same declarations to Pi's native dispatcher. */
export function bindPiRuntimeDeclarations(pi: ExtensionAPI, started: {
  tools: import('./security/pi-runtime-worker.ts').IsolatedPiTool[];
  events?: import('../../resources/extension-runtime/pi-runtime-contract.ts').IsolatedPiEventDeclaration[];
  commands?: import('../../resources/extension-runtime/pi-runtime-contract.ts').IsolatedPiCommand[];
}, invoke: <T>(method: string, value: object | (() => object), ctx: ExtensionContext,
  options?: { history?: boolean; signal?: AbortSignal; shutdown?: boolean; update?: (value: never) => void }) => Promise<T>,
  removers = new Set<() => void>(), enableCommands = true,
  argumentPreparation?: (name: string) => ToolDefinition["prepareArguments"], builtins?: ReadonlySet<string>) {
  validatePiRuntimeDeclarations(started);
  const admission = new ToolInputAdmission("Pi extension");
    for (const descriptor of started.tools) {
      if (!admission.accepts(descriptor.name, descriptor.parameters)) continue;
      const prepareArguments = argumentPreparation?.(descriptor.name);
      const direct = builtins?.has(descriptor.name) === true && descriptor.exposure !== "hidden";
      pi.registerTool({ ...descriptor,
        exposure: descriptor.exposure === "hidden" ? "hidden" : direct ? "direct" : "deferred",
        defaultActive: direct,
        ...(prepareArguments ? { prepareArguments } : {}),
        async execute(toolCallId, params, signal, onUpdate, ctx) {
          return await invoke('pi.execute', { name: descriptor.name, toolCallId, params }, ctx, { signal, update: onUpdate });
        }
      });
    }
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
    if (enableCommands) for (const declaration of started.commands ?? []) pi.registerCommand(declaration.name, { description: declaration.description,
      handler: async (args, ctx) => { await invoke('pi.command', { name: declaration.name, args }, ctx, { signal: ctx.signal }); } });
}
