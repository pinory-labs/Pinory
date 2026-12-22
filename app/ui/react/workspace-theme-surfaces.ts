import type { SettingsPageKey } from "../app/types";

export const settingsContentView = "settings-content";
export const conversationContentView = "conversation-content";
export const contentViews = new Map([
  [settingsContentView, "settings"], [conversationContentView, "conversation"], ["conversation-body", "conversation"],
  ["inspector-content", "inspector"], ["applications-content", "applications"],
  ["conversation-editor", "conversation-composer"], ["conversation-details", "conversation-tools"],
]);
export const conversationParts = ["conversation-tools", "conversation-history", "conversation-composer"] as const;

export function isConversationPart(id: string) {
  return conversationParts.some(part => part === (contentViews.get(id) ?? id));
}

export function themedSettingsAllowed(page: SettingsPageKey) {
  return page === "appearance" || page === "applications" || page === "projectStorage";
}

export function themeSurfaceOwner(id: string) {
  return isConversationPart(id) ? "conversation" : contentViews.get(id) ?? id;
}
