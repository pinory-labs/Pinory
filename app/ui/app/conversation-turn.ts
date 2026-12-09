import type { ChatMessage, ChatMessageBlock, ChatMessageUsage, MessagePage } from "./types";
import { aggregateCacheStatus, aggregateCacheCoverage } from "../../shared/cache-usage.ts";
import { displayModelProvider } from "../../shared/model-display.ts";

export type ConversationTurnMeta = {
  key: string;
  firstAssistantId: string | null;
  lastAssistantId: string | null;
  mediaTaskIds: readonly string[];
  modelLabel: string;
  usage: ChatMessageUsage | null;
  usageCalls: number;
  durationMs: number | null;
};

export type ConversationTurnProjection = Map<string, ConversationTurnMeta>;

export type AssistantRenderProjection = {
  blocksByAssistantId: Map<string, readonly ChatMessageBlock[]>;
  renderAnchorByAssistantId: Map<string, string>;
  hiddenAssistantIds: Set<string>;
};

/** Pi retains the assistant timestamp across partials, replay and persistence.
 * Never identify a partial by its text: equal replies can be separate calls. */
export function assistantSnapshotIdentity(message: ChatMessage | null): string | null {
  if (message?.role !== "assistant") return null;
  return message.timestamp
    ? JSON.stringify([message.timestamp, message.provider ?? "", message.model ?? ""])
    : `id:${message.id}`;
}

/** Extend only the active bubble; the settled transcript projection stays cached
 * while tokens arrive. The same anchor is used before and after message_end. */
export function projectLiveAssistant(
  messages: readonly ChatMessage[],
  projection: AssistantRenderProjection,
  live: ChatMessage | null
): ChatMessage | null {
  if (!live) return null;
  const previous = messages.at(-1);
  if (!previous || previous.role !== "assistant" || !isSettledAssistant(previous)) return live;
  const anchor = projection.renderAnchorByAssistantId.get(previous.id) ?? previous.id;
  const blocks = projection.blocksByAssistantId.get(anchor) ?? storedMessageBlocks(previous);
  const liveBlocks = storedMessageBlocks(live);
  if (![blocks, liveBlocks].some(items => items.some(block => block.type === "toolCall"))) return live;
  return { ...live, id: anchor, blocks: [...blocks, ...liveBlocks], content: undefined, displayBlocks: undefined };
}

export function persistedUserEntryId(message: ChatMessage): string | null {
  if (message.role !== "user") return null;
  const entryId = message.entryId?.trim() ?? "";
  if (!entryId || entryId.startsWith("pending-") || entryId.startsWith("local-user-")) return null;
  return entryId;
}

export function unpersistedUserClientMessageIds(messages: readonly ChatMessage[]): string[] {
  const clientMessageIds = new Set<string>();
  for (const message of messages) {
    if (message.role !== "user" || persistedUserEntryId(message)) continue;
    const clientMessageId = message.clientMessageId?.trim() ?? "";
    if (clientMessageId) clientMessageIds.add(clientMessageId);
  }
  return [...clientMessageIds];
}

export function hasPersistedUserClientMessageIds(
  messages: readonly ChatMessage[],
  expectedClientMessageIds: readonly string[],
  expectedMessages: readonly ChatMessage[] = []
): boolean {
  if (expectedClientMessageIds.length === 0) return true;
  const remaining = new Set(expectedClientMessageIds);
  const persistedUsers = messages.filter((message) => persistedUserEntryId(message));
  for (const message of messages) {
    if (!persistedUserEntryId(message)) continue;
    const clientMessageId = message.clientMessageId?.trim() ?? "";
    if (clientMessageId) remaining.delete(clientMessageId);
  }
  // Some session readers have already persisted the user entry but omit the
  // client correlation field. Match those entries by the exact submitted
  // text, while requiring a real entry id and using each entry only once.
  if (remaining.size > 0 && expectedMessages.length > 0) {
    const used = new Set<string>();
    for (const expected of expectedMessages) {
      const clientMessageId = expected.clientMessageId?.trim() ?? "";
      if (!clientMessageId || !remaining.has(clientMessageId) || expected.role !== "user") continue;
      const candidate = persistedUsers.find((message) =>
        !used.has(message.id)
        && message.clientMessageId?.trim() !== clientMessageId
        && message.text === expected.text
      );
      if (!candidate) continue;
      used.add(candidate.id);
      remaining.delete(clientMessageId);
    }
  }
  return remaining.size === 0;
}

export function isSettledMessagePageReady(
  page: MessagePage | null,
  minimumTotal: number,
  expectedClientMessageIds: readonly string[],
  expectedMessages: readonly ChatMessage[] = []
): page is MessagePage {
  return page !== null
    && page.total >= minimumTotal
    && hasPersistedUserClientMessageIds(page.messages, expectedClientMessageIds, expectedMessages);
}

export function buildConversationTurnProjection(
  messages: readonly ChatMessage[],
  fallbackModelLabel = "",
  renderAnchorByAssistantId: ReadonlyMap<string, string> = new Map()
): ConversationTurnProjection {
  const projection: ConversationTurnProjection = new Map();
  let turn: ChatMessage[] = [];
  let turnIndex = 0;

  const flush = () => {
    if (turn.length === 0) return;

    const assistants = turn.filter((message) => message.role === "assistant");
    const renderedAssistantIds = assistants.map((message) => renderAnchorByAssistantId.get(message.id) ?? message.id);
    const labels = orderedModelLabels(assistants);
    const usage = aggregateUsage(assistants);
    const durationMs = turnDurationMs(turn);
    const mediaTaskIds = [...new Set(turn.flatMap((message) => message.mediaTask?.taskId ? [message.mediaTask.taskId] : []))];
    const user = turn.find((message) => message.role === "user");
    const meta: ConversationTurnMeta = {
      // Saved history replaces the local entry id, but keeps the submission id.
      key: user?.clientMessageId ? `client:${user.clientMessageId}` : user?.id ?? `visible-turn-${turnIndex}`,
      firstAssistantId: renderedAssistantIds[0] ?? null,
      lastAssistantId: renderedAssistantIds.at(-1) ?? null,
      mediaTaskIds,
      modelLabel: labels.join(" -> ") || (assistants.length > 0 ? fallbackModelLabel : ""),
      usage: usage.calls > 0 ? usage.value : null,
      usageCalls: usage.calls,
      durationMs
    };

    for (const message of turn) projection.set(message.id, meta);
    turn = [];
    turnIndex += 1;
  };

  for (const message of messages) {
    if (message.role === "user" && turn.length > 0) flush();
    turn.push(message);
  }
  flush();

  return projection;
}

/** History can supply the user entry after replay has already displayed tools.
 * Match exact call identities to attach that provisional turn's view state. */
export function reconcileConversationTurnKeys(
  previous: readonly ChatMessage[],
  next: readonly ChatMessage[],
  previousTurns: ConversationTurnProjection,
  nextTurns: ConversationTurnProjection,
  stateKeys: readonly string[]
): Map<string, string> {
  const currentKeys = new Set([...nextTurns.values()].map(turn => turn.key));
  const missingKeys = new Set(stateKeys.filter(key => !currentKeys.has(key)));
  const aliases = new Map<string, string>();
  if (missingKeys.size === 0) return aliases;
  const calls = new Map<string, string>();
  for (const message of next) {
    const key = nextTurns.get(message.id)?.key;
    if (message.role !== "assistant" || !key) continue;
    for (const block of storedMessageBlocks(message)) {
      if (block.type === "toolCall" && block.toolCallId) calls.set(block.toolCallId, key);
    }
  }
  for (const message of previous) {
    const key = previousTurns.get(message.id)?.key;
    if (message.role !== "assistant" || !key || !missingKeys.has(key)) continue;
    for (const block of storedMessageBlocks(message)) {
      if (block.type !== "toolCall" || !block.toolCallId) continue;
      const nextKey = calls.get(block.toolCallId);
      if (nextKey) aliases.set(key, nextKey);
    }
  }
  return aliases;
}

export function formatTurnDuration(durationMs: number | null | undefined): string {
  if (durationMs === null || durationMs === undefined || !Number.isFinite(durationMs) || durationMs < 0) return "";
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return [
    ...(hours > 0 ? [`${hours}h`] : []),
    ...(minutes > 0 || hours > 0 ? [`${minutes}m`] : []),
    `${seconds}s`
  ].join(" ");
}

function turnDurationMs(messages: readonly ChatMessage[]): number | null {
  const startedAt = messages.find((message) => message.role === "user" && validTimestamp(message.timestamp))?.timestamp;
  const finishedAt = [...messages].reverse().find((message) => message.role === "assistant" && validTimestamp(message.timestamp))?.timestamp;
  if (!startedAt || !finishedAt) return null;
  const duration = Date.parse(finishedAt) - Date.parse(startedAt);
  return Number.isFinite(duration) && duration >= 0 ? duration : null;
}

function validTimestamp(value: string | undefined): boolean {
  return Boolean(value && Number.isFinite(Date.parse(value)));
}

/**
 * Match the loaded-transcript projection: once an assistant bubble enters
 * a tool loop, later assistant iterations stay in that bubble until a visible
 * non-assistant boundary. Live, failed, and pending messages remain separate.
 */
export function buildAssistantRenderProjection(
  messages: readonly ChatMessage[],
  displayBlocks: (message: ChatMessage) => readonly ChatMessageBlock[] = storedMessageBlocks
): AssistantRenderProjection {
  const blocksByAssistantId = new Map<string, readonly ChatMessageBlock[]>();
  const renderAnchorByAssistantId = new Map<string, string>();
  const hiddenAssistantIds = new Set<string>();
  let activeAssistant: { assistantId: string; hasToolCall: boolean; settled: boolean } | null = null;

  for (const message of messages) {
    if (message.role !== "assistant") {
      activeAssistant = null;
      continue;
    }

    const settled = isSettledAssistant(message);
    const renderedBlocks = displayBlocks(message);
    const hasToolCall = storedMessageBlocks(message).some((block) => block.type === "toolCall");
    const joinsActiveToolLoop = settled
      && activeAssistant?.settled
      && (hasToolCall || activeAssistant.hasToolCall);

    if (joinsActiveToolLoop && activeAssistant) {
      const anchorId = activeAssistant.assistantId;
      const anchorBlocks = blocksByAssistantId.get(anchorId) ?? [];
      blocksByAssistantId.set(anchorId, [...anchorBlocks, ...renderedBlocks]);
      renderAnchorByAssistantId.set(message.id, anchorId);
      hiddenAssistantIds.add(message.id);
      activeAssistant.hasToolCall ||= hasToolCall;
      continue;
    }

    blocksByAssistantId.set(message.id, renderedBlocks);
    renderAnchorByAssistantId.set(message.id, message.id);
    activeAssistant = { assistantId: message.id, hasToolCall, settled };
  }

  return { blocksByAssistantId, renderAnchorByAssistantId, hiddenAssistantIds };
}

function orderedModelLabels(messages: readonly ChatMessage[]): string[] {
  const labels: string[] = [];

  for (const message of messages) {
    const label = message.provider && message.model
      ? `${displayModelProvider(message.provider)} / ${message.model}`
      : message.model ?? "";
    if (label && labels.at(-1) !== label) labels.push(label);
  }

  return labels;
}

function aggregateUsage(messages: readonly ChatMessage[]): { value: ChatMessageUsage; calls: number } {
  const value: ChatMessageUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const seen = new Set<string>();
  let calls = 0;
  let cost = 0;
  const usages: ChatMessageUsage[] = [];

  for (const message of messages) {
    if (!message.usage) continue;
    const identity = message.entryId || message.clientMessageId || message.id;
    if (seen.has(identity)) continue;
    seen.add(identity);
    usages.push(message.usage);
    calls += 1;
    value.input += message.usage.input;
    value.output += message.usage.output;
    value.cacheRead += message.usage.cacheRead;
    value.cacheWrite += message.usage.cacheWrite;
    cost += message.usage.cost?.total ?? 0;
  }

  if (cost > 0) value.cost = { total: cost };
  value.cacheStatus = aggregateCacheStatus(usages);
  value.cacheCoverage = aggregateCacheCoverage(usages);
  return { value, calls };
}

function storedMessageBlocks(message: ChatMessage): readonly ChatMessageBlock[] {
  if (message.displayBlocks) return message.displayBlocks;
  if (message.blocks) return message.blocks;
  return Array.isArray(message.content) ? message.content : [];
}

function isSettledAssistant(message: ChatMessage): boolean {
  return message.status !== "pending"
    && message.status !== "failed"
    && !message.error
    && !message.errorMessage
    && message.stopReason !== "error";
}
