import { existsSync } from "node:fs";
import { join } from "node:path";
import { readSettingsRecord, isSettingsRecord } from "./extension-settings.ts";
import { writeJsonAtomic } from "./json-file.ts";
import type { SettingsManager } from "@earendil-works/pi-coding-agent";
import type { Model } from "@earendil-works/pi-ai";

export const piCompactionDefaults = {
  enabled: true,
  reserveTokens: 16_384,
  keepRecentTokens: 20_000
} as const;

export const pinoryCompactionDefaults = {
  absoluteTokenLimit: 0,
  failureCooldownMs: 30_000,
  maxConsecutiveFailures: 2,
  maxConsecutiveInvalid: 2
} as const;

export type PinoryCompactionSettings = {
  absoluteTokenLimit: number;
  failureCooldownMs: number;
  maxConsecutiveFailures: number;
  maxConsecutiveInvalid: number;
};

export type EffectiveCompactionSettings = {
  enabled: boolean;
  reserveTokens: number;
  keepRecentTokens: number;
  absoluteTokenLimit: number;
  failureCooldownMs: number;
  maxConsecutiveFailures: number;
  maxConsecutiveInvalid: number;
};

export type CompactionSettingsSummary = {
  effective: EffectiveCompactionSettings;
  pi: { enabled: boolean; reserveTokens: number; keepRecentTokens: number };
  pinory: PinoryCompactionSettings;
  projectOverride: Record<string, unknown>;
  globalOverride: Record<string, unknown>;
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

export function readCompactionSettingsSummary(cwd: string, agentDir: string): CompactionSettingsSummary {
  const globalSettings = readSettingsRecord(join(agentDir, "settings.json"));
  const projectSettings = readSettingsRecord(join(cwd, ".pi", "settings.json"));
  const globalPi = readPiCompactionRecord(globalSettings);
  const projectPi = readPiCompactionRecord(projectSettings);
  const pi = normalizePiCompaction({ ...globalPi, ...projectPi });
  const globalOverride = readPinoryCompactionRecord(join(agentDir, "settings.json"));
  const projectOverride = readPinoryCompactionRecord(join(cwd, ".pi", "settings.json"));
  const pinory = normalizePinoryCompaction({ ...globalOverride, ...projectOverride });
  return {
    effective: { ...pi, ...pinory },
    pi,
    pinory,
    projectOverride,
    globalOverride
  };
}

export function updateCompactionSettings(options: {
  cwd: string;
  agentDir: string;
  scope: "global" | "project";
  enabled?: boolean;
  reserveTokens?: number;
  keepRecentTokens?: number;
  absoluteTokenLimit?: number;
  failureCooldownMs?: number;
  maxConsecutiveFailures?: number;
  maxConsecutiveInvalid?: number;
}): CompactionSettingsSummary {
  const settingsPath = options.scope === "global"
    ? join(options.agentDir, "settings.json")
    : join(options.cwd, ".pi", "settings.json");
  const settings = readSettingsRecord(settingsPath);
  const pi = isSettingsRecord(settings.compaction) ? { ...settings.compaction } : {};
  const pinoryRoot = isSettingsRecord(settings.pinory) ? { ...settings.pinory } : {};
  const pinory = isSettingsRecord(pinoryRoot.compaction) ? { ...pinoryRoot.compaction } : {};
  for (const [key, value] of Object.entries({
    enabled: options.enabled,
    reserveTokens: options.reserveTokens,
    keepRecentTokens: options.keepRecentTokens,
    absoluteTokenLimit: options.absoluteTokenLimit,
    failureCooldownMs: options.failureCooldownMs,
    maxConsecutiveFailures: options.maxConsecutiveFailures,
    maxConsecutiveInvalid: options.maxConsecutiveInvalid
  })) {
    if (value !== undefined) {
      if (key === "enabled" || key === "reserveTokens" || key === "keepRecentTokens") pi[key] = value;
      else pinory[key] = value;
    }
  }
  if (Object.keys(pi).length > 0) settings.compaction = pi;
  if (Object.keys(pinory).length > 0) settings.pinory = { ...pinoryRoot, compaction: pinory };
  writeJsonAtomic(settingsPath, settings);
  return readCompactionSettingsSummary(options.cwd, options.agentDir);
}

function readPiCompactionRecord(settings: Record<string, unknown>): Record<string, unknown> {
  return isSettingsRecord(settings.compaction) ? settings.compaction : {};
}

function readPinoryCompactionRecord(path: string): Record<string, unknown> {
  if (!existsSync(path)) return {};
  const settings = readSettingsRecord(path);
  const pinory = isSettingsRecord(settings.pinory) ? settings.pinory : {};
  return isSettingsRecord(pinory.compaction) ? pinory.compaction : {};
}

function normalizePiCompaction(value: Record<string, unknown>) {
  return {
    enabled: typeof value.enabled === "boolean" ? value.enabled : piCompactionDefaults.enabled,
    reserveTokens: nonNegativeInteger(value.reserveTokens, piCompactionDefaults.reserveTokens),
    keepRecentTokens: nonNegativeInteger(value.keepRecentTokens, piCompactionDefaults.keepRecentTokens)
  };
}

function normalizePinoryCompaction(value: Record<string, unknown>): PinoryCompactionSettings {
  return {
    absoluteTokenLimit: nonNegativeInteger(value.absoluteTokenLimit, pinoryCompactionDefaults.absoluteTokenLimit),
    failureCooldownMs: nonNegativeInteger(value.failureCooldownMs, pinoryCompactionDefaults.failureCooldownMs),
    maxConsecutiveFailures: Math.max(1, nonNegativeInteger(value.maxConsecutiveFailures, pinoryCompactionDefaults.maxConsecutiveFailures)),
    maxConsecutiveInvalid: Math.max(1, nonNegativeInteger(value.maxConsecutiveInvalid, pinoryCompactionDefaults.maxConsecutiveInvalid))
  };
}

function nonNegativeInteger(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : fallback;
}
