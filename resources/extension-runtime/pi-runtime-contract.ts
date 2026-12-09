/** The JSON subset of Pi's native ExtensionAPI. No alternate event runner. */
export const ISOLATED_PI_EVENTS = [
  'session_start', 'session_info_changed', 'session_tree', 'session_compact',
  'session_compact_failed', 'session_shutdown', 'before_agent_start', 'context',
  'agent_start', 'agent_end', 'agent_settled', 'turn_start', 'turn_end',
  'tool_call', 'tool_result', 'input',
] as const;
export type IsolatedPiEvent = typeof ISOLATED_PI_EVENTS[number];
export const isIsolatedPiEvent = (event: unknown): event is IsolatedPiEvent =>
  typeof event === 'string' && (ISOLATED_PI_EVENTS as readonly string[]).includes(event);

/** Small synchronous context snapshot; transcripts are never copied implicitly. */
export type IsolatedPiContext = {
  session?: { id: string; leafId: string | null; name?: string };
  mode?: string;
  idle?: boolean;
  trusted?: boolean;
  pending?: boolean;
  usage?: { tokens: number | null; contextWindow: number; percent: number | null };
  model?: { id: string; provider: string; name: string; api: string; reasoning: boolean;
    contextWindow: number; maxTokens: number; input: readonly string[] };
  thinkingLevel?: string;
};
export type IsolatedPiEventDeclaration = { id: string; event: IsolatedPiEvent };
export type IsolatedPiCommand = { name: string; description?: string };
export type IsolatedPiCallbackResult = {
  active: boolean;
  result?: unknown;
  /** This is Pi's existing mutable section object, not a second prompt builder. */
  sections?: Record<string, string>;
};
export type IsolatedPiContextOperation = 'ui.notify' | 'ui.setStatus' | 'waitForIdle' | 'session.state';
export const ISOLATED_PI_TOOL_FIELDS = [
  'name', 'label', 'description', 'parameters', 'promptSnippet', 'promptGuidelines', 'constrainedSampling',
  'renderShell', 'outputSchema', 'exposure', 'namespace', 'annotations', 'defaultActive', 'executionMode'
] as const;

/** Check declarations at both ends; package code cannot self-attest its wire data. */
export function validatePiRuntimeDeclarations(value: unknown): void {
  const object = (item: unknown): item is Record<string, unknown> => !!item && typeof item === 'object' && !Array.isArray(item);
  const text = (item: unknown, max: number): item is string => typeof item === 'string' && item.length > 0 && item.length <= max;
  if (!object(value) || !Array.isArray(value.tools)) throw new Error('Invalid isolated Pi declarations');
  for (const [kind, items] of Object.entries({ tools: value.tools, events: value.events ?? [], commands: value.commands ?? [] })) {
    if (!Array.isArray(items) || items.length > 128) throw new Error('Invalid or excessive Pi ' + kind + ' declarations');
    const names = new Set<string>();
    for (const item of items) {
      if (!object(item)) throw new Error('Invalid Pi ' + kind + ' declaration');
      const key = kind === 'events' ? item.id : item.name;
      if (!text(key, 128) || names.has(key)) throw new Error('Invalid or duplicate Pi ' + kind + ' declaration');
      names.add(key);
      if (kind === 'tools' && (!text(item.label, 1024) || !text(item.description, 65536) || !object(item.parameters)
        || Object.keys(item).some(field => !(ISOLATED_PI_TOOL_FIELDS as readonly string[]).includes(field))))
        throw new Error('Invalid Pi tool declaration');
      if (kind === 'events' && !isIsolatedPiEvent(item.event)) throw new Error('Invalid Pi event declaration');
      if (kind === 'commands' && (!/^[a-z][a-z0-9:_-]{0,63}$/i.test(key)
        || item.description !== undefined && (typeof item.description !== 'string' || item.description.length > 8192)))
        throw new Error('Invalid Pi command declaration');
    }
  }
}

/** Reject callbacks and values JSON would silently damage at the boundary. */
export function piWireValue<T>(value: T, label: string): T {
  const visit = (item: unknown, seen: Set<object>) => {
    if (typeof item === 'function' || typeof item === 'bigint' || typeof item === 'symbol'
      || typeof item === 'number' && !Number.isFinite(item)) throw new Error(label + ' must be JSON-serializable');
    if (!item || typeof item !== 'object') return;
    if (seen.has(item)) throw new Error(label + ' contains a cycle');
    seen.add(item);
    for (const child of Object.values(item)) visit(child, seen);
    seen.delete(item);
  };
  visit(value, new Set());
  const encoded = JSON.stringify(value);
  if (encoded === undefined) throw new Error(label + ' must be JSON-serializable');
  return JSON.parse(encoded) as T;
}
