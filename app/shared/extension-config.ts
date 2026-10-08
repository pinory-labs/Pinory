/** Common settings contract. Apps and plugins keep separate manifests and namespaces. */
export type ExtensionConfigHint = {
  label?: string;
  help?: string;
  placeholder?: string;
  sensitive?: boolean;
  advanced?: boolean;
  /** Exclude this field or object subtree from the host's generated form. */
  hidden?: boolean;
  multiline?: boolean;
  enumLabels?: Record<string, string>;
  itemEnumLabels?: Record<string, string>;
  modelKind?: "chat" | "embedding" | "imageGeneration" | "videoGeneration" | "textToSpeech" | "speechToText";
};
export type ExtensionConfigPanel = { entry: string; rpcEntry?: string; height?: number; timeoutMs?: number };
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
