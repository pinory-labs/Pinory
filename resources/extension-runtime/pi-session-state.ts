import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

type Query = { section: string; customType: string; detail: string } | { userTurns: true };
type State = { section?: string; detail?: string; userTurns?: number };
export const readSessionStatePort = Symbol.for("pinory.pi.readSessionState");
export const countArchivedUserTurnsPort = Symbol.for("pinory.pi.countArchivedUserTurns");
type Reader = (query: Query) => Promise<State>;
type Session = ExtensionContext["sessionManager"] & {
  [countArchivedUserTurnsPort]?: (leaf: string) => number | undefined;
};

function countUserTurns(session: Session): number {
  let count = 0;
  for (let id = session.getLeafId(); id;) {
    const archived = session[countArchivedUserTurnsPort]?.(id);
    if (archived !== undefined) return count + archived;
    const entry = session.getEntry(id);
    if (!entry) break;
    if (entry.type === "message" && entry.message.role === "user") count++;
    id = entry.parentId;
  }
  return count;
}

/** Read bounded metadata from the current Pi session, without copying its transcript. */
export async function readPiSessionState(ctx: ExtensionContext, query: Query): Promise<State> {
  const remote = (ctx as ExtensionContext & { [readSessionStatePort]?: Reader })[readSessionStatePort];
  return remote ? remote(query) : projectPiSessionState(ctx, query);
}

/** Resolve the same view for native and isolated extensions. No session or branch ID is accepted. */
export function projectPiSessionState(ctx: Pick<ExtensionContext, "sessionManager">, query: unknown): State {
  if (!query || typeof query !== "object" || Array.isArray(query)) throw new Error("Invalid Pi session state query");
  const record = query as Record<string, unknown>;
  if (Object.keys(record).length === 1 && record.userTurns === true)
    return { userTurns: countUserTurns(ctx.sessionManager) };
  const key = (value: unknown): value is string => typeof value === "string" && /^[a-z0-9_-]{1,96}$/i.test(value);
  if (Object.keys(record).length !== 3 || !key(record.section) || !key(record.customType) || !key(record.detail))
    throw new Error("Invalid Pi session state query");
  const { section, customType, detail } = record;
  const messages = ctx.sessionManager.buildSessionProjection().messages;
  const state: State = {};
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (message.role === "system" && Object.hasOwn(message.sections ?? {}, section)) {
      const value = message.sections?.[section];
      if (typeof value === "string" && Buffer.byteLength(value) <= 24 * 1024) state.section = value;
      break;
    }
    if (state.detail === undefined && message.role === "custom" && message.customType === customType
      && message.details && typeof message.details === "object" && Object.hasOwn(message.details, detail)) {
      const value = (message.details as Record<string, unknown>)[detail];
      if (typeof value === "string" && Buffer.byteLength(value) <= 1024) state.detail = value;
    }
  }
  return state;
}
