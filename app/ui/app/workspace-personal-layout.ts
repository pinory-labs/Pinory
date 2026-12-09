export type WorkspaceRegion = "top" | "bottom";
export type ScreenVariant = "wide" | "narrow";
export type SessionPin = { owner: string; session: string };
export type WorkspacePersonalLayout = {
  hidden: Record<ScreenVariant, WorkspaceRegion[]>;
  pins: SessionPin[];
};

const prefix = "pinory.workspace.personal.v1:";
const accountPrefix = (user: string) => `${prefix}${encodeURIComponent(user)}:`;
export const personalLayoutKey = (user: string, project: string) => `${accountPrefix(user)}${encodeURIComponent(project)}`;
export const emptyPersonalLayout = (): WorkspacePersonalLayout => ({ hidden: { wide: [], narrow: [] }, pins: [] });
const maxPins = 24;
const boundedId = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 160;
export const samePin = (a: SessionPin, b: SessionPin) => a.owner === b.owner && a.session === b.session;

export function decodePersonalLayout(raw: string | null): WorkspacePersonalLayout {
  if (!raw || raw.length > 10_000) return emptyPersonalLayout();
  try {
    const value = JSON.parse(raw);
    const hidden = (variant: ScreenVariant) => (["top", "bottom"] as const)
      .filter(region => Array.isArray(value?.hidden?.[variant]) && value.hidden[variant].includes(region));
    const pins: SessionPin[] = [];
    if (Array.isArray(value?.pins)) for (const pin of value.pins) {
      if (boundedId(pin?.owner) && boundedId(pin?.session) && !pins.some(item => samePin(item, pin))) {
        pins.push({ owner: pin.owner, session: pin.session });
        if (pins.length === maxPins) break;
      }
    }
    return { hidden: { wide: hidden("wide"), narrow: hidden("narrow") }, pins };
  } catch { return emptyPersonalLayout(); }
}

export function changeRegion(value: WorkspacePersonalLayout, variant: ScreenVariant, region: WorkspaceRegion, shown: boolean): WorkspacePersonalLayout {
  const remaining = value.hidden[variant].filter(item => item !== region);
  return { ...value, hidden: { ...value.hidden, [variant]: shown ? remaining : [...remaining, region] } };
}

export function changePin(value: WorkspacePersonalLayout, pin: SessionPin, pinned: boolean): WorkspacePersonalLayout {
  if (!boundedId(pin.owner) || !boundedId(pin.session)) return value;
  const remaining = value.pins.filter(item => !samePin(item, pin));
  if (pinned && remaining.length >= maxPins) throw new Error(`每个项目最多固定 ${maxPins} 条会话，请先取消一条。`);
  return { ...value, pins: pinned ? [pin, ...remaining] : remaining };
}

/** Recovery only touches this account's preferences in this browser. */
export function clearPersonalLayouts(storage: Pick<Storage, "length" | "key" | "removeItem">, user: string): void {
  const own = accountPrefix(user);
  for (let i = storage.length - 1; i >= 0; i--) {
    const key = storage.key(i);
    if (key?.startsWith(own)) storage.removeItem(key);
  }
}
