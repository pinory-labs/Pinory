export type ExtensionDraft = {
  enabled: boolean;
  backgroundEnabled: boolean;
  config: Record<string, unknown>;
};

/** Refresh server values without overwriting edits made while a request was in flight. */
export function refreshExtensionDrafts(
  previous: Record<string, ExtensionDraft>,
  next: Record<string, ExtensionDraft>,
  drafts: Record<string, ExtensionDraft>
): Record<string, ExtensionDraft> {
  return Object.fromEntries(Object.entries(next).map(([key, current]) => {
    const original = previous[key], draft = drafts[key];
    if (!original || !draft) return [key, current];
    return [key, {
      enabled: draft.enabled === original.enabled ? current.enabled : draft.enabled,
      backgroundEnabled: draft.backgroundEnabled === original.backgroundEnabled ? current.backgroundEnabled : draft.backgroundEnabled,
      config: JSON.stringify(draft.config) === JSON.stringify(original.config) ? current.config : draft.config
    }];
  }));
}
