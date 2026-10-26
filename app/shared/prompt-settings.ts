export const promptKinds = ["agents", "system", "append"] as const;
export type PromptKind = typeof promptKinds[number];
export type PromptScope = "builtin" | "global" | "project";
export type WritablePromptScope = Exclude<PromptScope, "builtin">;

export const promptFileNames: Record<PromptKind, readonly string[]> = {
  agents: ["AGENTS.md", "agents.md"],
  system: ["SYSTEM.md", "system.md"],
  append: ["APPEND_SYSTEM.md", "append_system.md"]
};
export const promptLabels: Record<PromptKind, string> = {
  agents: "角色与工作规则", system: "基础系统规则", append: "补充系统规则"
};
export const promptFileMaxBytes = 256 * 1024;
export interface PromptSettingsFile {
  kind: PromptKind;
  scope: PromptScope;
  path: string;
  exists: boolean;
  content: string;
  revision: string;
}
export interface PromptSettingsChange {
  kind: PromptKind;
  scope: WritablePromptScope;
  content: string;
  revision: string;
}
