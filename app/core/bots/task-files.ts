export type TaskFile = { name: string; content: Uint8Array };
import type { UiExtensionManifest } from "../types.ts";
import type { BotExtensionConfigState } from "./configuration-snapshot.ts";

export function botFileSegments(name: string): string[] {
  const parts = name.split('/');
  if (parts.length > 12 || name.length > 240 || parts.some((part) =>
    !/^(?!\.{1,2}$)[\p{L}\p{M}\p{N}_ .()-]{1,120}$/u.test(part) ||
      part.endsWith('.') || part.endsWith(' ') || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)))
    throw new Error('Bot 文件名称不受支持');
  return parts;
}
export { maxBotOutputBytes, maxBotOutputFiles } from "../../shared/bots.ts";
export type { BotHostCapabilityGrant } from "./host-capabilities.ts";
export type BotPackageMcp = {
  name: string; toolLoading?: "eager" | "deferred";
  tools?: import("../types.ts").UiMcpToolConfig[];
  connectionTimeoutMs?: number; requestTimeoutMs?: number; toolTimeouts?: Record<string, number>;
} & ({ entry: string; handler: string } | {
  transport: "stdio"; entry: string; args: string[];
  protocolVersion?: "2024-11-05" | "2025-03-26" | "2025-06-18" | "2025-11-25" | "2026-07-28";
} | {
  transport: "command"; command: string; cwd?: string; args: string[];
  env?: Record<string, string>;
  environment?: import("../types.ts").UiMcpServerConfig["environment"];
  protocolVersion?: import("../types.ts").UiMcpServerConfig["protocolVersion"];
} | {
  transport: "business"; entry: string; handler: string;
  adapter: import("../types.ts").ExtensionMcpAdapter; version: string;
});
export type BotPackage = { label: string; entries: string[];
  package?: { id: string; kind: "app" | "plugin"; directory: string; servers: BotPackageMcp[];
    manifest: UiExtensionManifest; config: BotExtensionConfigState; sourceDataTarget?: string } };
export type BotWorkerInitialization = {
  extensions: BotPackage[];
  skills: Array<import("../skill-runtime.ts").LoadedSkillPackage & { runtimeRoot?: string; sourceDataTarget?: string }>;
  hostCapabilities: import("./host-capabilities.ts").BotHostCapabilityGrant[];
};
