export type AgentModelPreference = { mode: "inherit" } | { mode: "select"; provider: string; modelId: string; thinking?: string };
export type AgentExtensionPreference = { mode: "inherit" } | { mode: "select"; extensionIds: string[] };
export type AgentPreferences = {
  name: string;
  description: string;
  model: AgentModelPreference;
  extensions: AgentExtensionPreference;
};
export type ProjectAgent = AgentPreferences & { id: string; projectId: string; isDefault: boolean; instructions: string };
export type BotHostingStatus = "ready" | "local" | "loopback" | "disabled" | "pending" | "unapproved" | "legacy";
export type WorkspaceShellPolicy = {
  deploymentKind: "personal-local" | "enterprise" | "cloud";
  projectNavigation: "local-picker" | "managed";
  privateBots?: boolean;
  authorBots?: boolean;
  hostedBots?: boolean;
  botHostingStatus?: BotHostingStatus;
  externalBots?: boolean;
};
export const defaultAgentPreferences = (name: string, description = "日常事务"): AgentPreferences => ({
  name, description, model: { mode: "inherit" }, extensions: { mode: "inherit" },
});

/** Applies the same whole-package choice to composer metadata and runtime resources. */
export function agentAllowsCapability(preference: AgentExtensionPreference | undefined, item: { extensionKind?: "app" | "plugin"; pluginId?: string; skillName?: string }): boolean {
  if (!preference || preference.mode === "inherit") return true;
  const id = item.pluginId ? `${item.extensionKind ?? "plugin"}:${item.pluginId}` : item.skillName ? `skill:${item.skillName}` : undefined;
  return Boolean(id && preference.extensionIds.includes(id));
}
