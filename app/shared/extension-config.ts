/** Common settings contract. Apps and plugins keep separate manifests and namespaces. */
export type ExtensionConfigText = {
  label?: string;
  help?: string;
  placeholder?: string;
  enumLabels?: Record<string, string>;
  itemEnumLabels?: Record<string, string>;
};
export type ExtensionConfigHint = ExtensionConfigText & {
  locales?: Record<string, ExtensionConfigText>;
  sensitive?: boolean;
  advanced?: boolean;
  multiline?: boolean;
  modelKind?: "chat" | "embedding" | "imageGeneration" | "videoGeneration" | "textToSpeech" | "speechToText";
};
export type ExtensionConfigPanel = { entry: string; rpcEntry?: string; height?: number; timeoutMs?: number; networkMethods?: string[] };
export type ExtensionConfigDeclaration = {
  configSchema?: unknown;
  uiHints: Record<string, ExtensionConfigHint>;
  configPanel?: ExtensionConfigPanel;
};
export type ExtensionConfigState<T = unknown> = {
  system: Record<string, T>;
  global: Record<string, T>;
  project: Record<string, T>;
  globalEffective: Record<string, T>;
  effective: Record<string, T>;
  globalSettingsPath: string;
  projectSettingsPath: string;
};
