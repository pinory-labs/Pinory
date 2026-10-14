import { existsSync } from "node:fs";
import { join } from "node:path";
import { readSettingsRecord, isSettingsRecord } from "./extension-settings.ts";
import { DEFAULT_COMPACTION_SETTINGS, type SettingsManager } from "@earendil-works/pi-coding-agent";
import type { Model } from "@earendil-works/pi-ai";

export const piCompactionDefaults = DEFAULT_COMPACTION_SETTINGS;

export const pinoryCompactionDefaults = {
  failureCooldownMs: 30_000,
  maxConsecutiveFailures: 2,
  maxConsecutiveInvalid: 2
} as const;

export type PinoryCompactionSettings = {
  failureCooldownMs: number;
  maxConsecutiveFailures: number;
  maxConsecutiveInvalid: number;
};

export type EffectiveCompactionSettings = {
  enabled: boolean;
  reserveTokens: number;
  keepRecentTokens: number;
  failureCooldownMs: number;
  maxConsecutiveFailures: number;
  maxConsecutiveInvalid: number;
};

export function readPinoryCompactionSettings(cwd: string, agentDir: string): PinoryCompactionSettings {
  const global = readPinoryCompactionRecord(join(agentDir, "settings.json"));
  const project = readPinoryCompactionRecord(join(cwd, ".pi", "settings.json"));
  return normalizePinoryCompaction({ ...global, ...project });
}

export function resolveCompactionSettings(
  settingsManager: SettingsManager,
  cwd: string,
  agentDir: string,
  model?: Pick<Model<string>, "provider" | "id">
): EffectiveCompactionSettings {
  const pi = settingsManager.getCompactionSettings(model);
  const pinory = readPinoryCompactionSettings(cwd, agentDir);
  return { ...pi, ...pinory };
}

function readPinoryCompactionRecord(path: string): Record<string, unknown> {
  if (!existsSync(path)) return {};
  const settings = readSettingsRecord(path);
  const pinory = isSettingsRecord(settings.pinory) ? settings.pinory : {};
  return isSettingsRecord(pinory.compaction) ? pinory.compaction : {};
}

function normalizePinoryCompaction(value: Record<string, unknown>): PinoryCompactionSettings {
  return {
    failureCooldownMs: nonNegativeInteger(value.failureCooldownMs, pinoryCompactionDefaults.failureCooldownMs),
    maxConsecutiveFailures: Math.max(1, nonNegativeInteger(value.maxConsecutiveFailures, pinoryCompactionDefaults.maxConsecutiveFailures)),
    maxConsecutiveInvalid: Math.max(1, nonNegativeInteger(value.maxConsecutiveInvalid, pinoryCompactionDefaults.maxConsecutiveInvalid))
  };
}

function nonNegativeInteger(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : fallback;
}
