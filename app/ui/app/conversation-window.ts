export const initialConversationPartBudget = 60;
export const fullConversationPartBudget = 300;
export const conversationPartPageSize = 300;
export const fullyRenderedRecentTurnCount = 6;

export type ConversationWindow<T> = {
  items: T[];
  hiddenItemCount: number;
  hiddenTurnCount: number;
};

type TurnRange = {
  start: number;
  end: number;
};

export function selectRecentConversationTurns<T>(
  items: readonly T[],
  partBudget: number,
  isUser: (item: T) => boolean,
  partCount: (item: T) => number
): ConversationWindow<T> {
  if (items.length === 0) return { items: [], hiddenItemCount: 0, hiddenTurnCount: 0 };

  const turns = conversationTurnRanges(items, isUser);
  const budget = Math.max(1, Math.floor(partBudget));
  let selectedStart = turns.at(-1)?.start ?? 0;
  let selectedParts = 0;
  let selectedTurns = 0;

  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const turn = turns[index];
    if (!turn) continue;
    let turnParts = 0;
    for (let itemIndex = turn.start; itemIndex < turn.end; itemIndex += 1) {
      const item = items[itemIndex];
      if (item !== undefined) turnParts += Math.max(1, Math.floor(partCount(item)));
    }
    if (selectedTurns > 0 && selectedParts + turnParts > budget) break;
    selectedStart = turn.start;
    selectedParts += turnParts;
    selectedTurns += 1;
  }

  return {
    items: items.slice(selectedStart),
    hiddenItemCount: selectedStart,
    hiddenTurnCount: Math.max(turns.length - selectedTurns, 0)
  };
}

export function idsOutsideRecentTurns<T>(
  items: readonly T[],
  recentTurnCount: number,
  isUser: (item: T) => boolean,
  id: (item: T) => string
): Set<string> {
  const turns = conversationTurnRanges(items, isUser);
  const firstFullyRenderedTurn = Math.max(turns.length - Math.max(0, recentTurnCount), 0);
  const cutoff = turns[firstFullyRenderedTurn]?.start ?? items.length;
  return new Set(items.slice(0, cutoff).map(id));
}

function conversationTurnRanges<T>(items: readonly T[], isUser: (item: T) => boolean): TurnRange[] {
  const turns: TurnRange[] = [];
  let start = 0;

  for (let index = 1; index < items.length; index += 1) {
    const item = items[index];
    if (item !== undefined && isUser(item)) {
      turns.push({ start, end: index });
      start = index;
    }
  }
  turns.push({ start, end: items.length });
  return turns;
}
