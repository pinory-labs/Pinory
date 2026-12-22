import type { BotProjectFile } from "../../shared/bots.ts";

type Quote = { id: string; preview: string };
type Attempt = { id: string; text: string; attachmentOnly: boolean; maximum: number; configuredMaximum: string; files: BotProjectFile[]; quote?: Quote; freeOnly: boolean };
type Draft = { text: string; files: BotProjectFile[]; attempt?: Attempt; quote?: Quote };
const empty: Draft = { text: "", files: [] };

// A retry must keep the original request ID and translated text even after a language change.
export function botSubmission({ text, files, quote, attempt }: Draft, maximum: string, attachmentPrompt: string) {
  const input = text.trim();
  const attachmentOnly = !input && files.length > 0;
  const sameAttempt = attempt && attempt.configuredMaximum === maximum && attempt.files === files && attempt.quote === quote &&
    attempt.attachmentOnly === attachmentOnly && (attachmentOnly || attempt.text === input) ? attempt : undefined;
  return { message: sameAttempt?.text ?? (attachmentOnly ? attachmentPrompt : input), sameAttempt, attachmentOnly };
}

// The workspace already keeps Agent drafts in memory. Keep only project
// references and the original submit ID when a Bot conversation is switched.
const data = new Map<string, Draft>();
const listeners = new Map<string, Set<() => void>>();
const maximumDrafts = 100;
export const botDraft = (key: string) => data.get(key) ?? empty;
export function updateBotDraft(key: string, edit: (draft: Draft) => Draft) {
  const draft = edit(botDraft(key));
  data.delete(key);
  if (draft.text || draft.files.length || draft.attempt || draft.quote) data.set(key, draft);
  listeners.get(key)?.forEach(notify => notify());
  if (data.size > maximumDrafts) {
    const oldest = [...data.keys()].find(id => !listeners.has(id) && !data.get(id)?.attempt)
      ?? [...data.keys()].find(id => !listeners.has(id));
    if (oldest) data.delete(oldest);
  }
}
export function watchBotDraft(key: string, notify: () => void) {
  const set = listeners.get(key) ?? new Set();
  listeners.set(key, set);
  set.add(notify);
  return () => { set.delete(notify); if (!set.size) listeners.delete(key); };
}
