import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { agentDir, resourceExtensionsDir } from "../core/paths.ts";
import { readPluginEnableState } from "../core/plugin-manifest.ts";
import type { UiProject } from "../core/types.ts";
import { loadedPiChannels, loadPiChannels } from "./runtime-loader.ts";

export type ChannelServiceReason = "startup" | "reload" | "shutdown" | "project-delete";

const piChannelsPluginId = "pi-channels";
const piChannelsExtensionDir = join(resourceExtensionsDir, piChannelsPluginId);

let reconcileQueue: Promise<void> = Promise.resolve();

export function scheduleChannelServicesReconcile(projects: UiProject[], reason: ChannelServiceReason): void {
  const snapshot = projects.map((project) => ({ ...project }));
  const timer = setTimeout(() => {
    void reconcileChannelServices(snapshot, reason).catch((error: unknown) => {
      console.warn(`[PiAgentUI] channel supervisor failed: ${formatError(error)}`);
    });
  }, 0);
  timer.unref();
}

export function reconcileChannelServices(projects: UiProject[], reason: ChannelServiceReason): Promise<void> {
  const next = reconcileQueue.catch(() => {}).then(() => runChannelServicesReconcile(projects, reason));
  reconcileQueue = next.catch((error: unknown) => {
    console.warn(`[PiAgentUI] channel supervisor failed: ${formatError(error)}`);
  });
  return next;
}

export async function stopChannelServicesForProject(projectDir: string, reason: ChannelServiceReason): Promise<void> {
  await stopLoadedPiChannels(projectDir, reason);
}

export async function stopAllChannelServices(projects: UiProject[], reason: ChannelServiceReason): Promise<void> {
  await Promise.allSettled(projects.map((project) => stopLoadedPiChannels(project.path, reason)));
}

async function runChannelServicesReconcile(projects: UiProject[], reason: ChannelServiceReason): Promise<void> {
  const seen = new Set<string>();
  for (const project of projects) {
    const projectDir = resolve(project.path);
    const key = projectDir.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    if (!existsSync(projectDir) || !isPiChannelsEnabledForProject(projectDir)) {
      await stopLoadedPiChannels(projectDir, reason);
      continue;
    }

    const piChannels = await loadPiChannels();
    await piChannels.startPiChannelsProject(projectDir);
  }
}

function isPiChannelsEnabledForProject(projectDir: string): boolean {
  if (!existsSync(piChannelsExtensionDir)) return false;
  return readPluginEnableState(projectDir, agentDir, piChannelsPluginId).loadEnabled;
}

async function stopLoadedPiChannels(projectDir: string, reason: ChannelServiceReason): Promise<void> {
  const piChannelsPromise = loadedPiChannels();
  if (!piChannelsPromise) return;
  const piChannels = await piChannelsPromise;
  await piChannels.stopPiChannelsProject(projectDir, reason === "reload" ? "reload" : "shutdown");
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
