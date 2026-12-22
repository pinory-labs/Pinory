import { currentInterfaceText } from "./interface-messages.ts";
import type { AppLaunch, BadgeResult, PlatformCapabilities } from "../../../resources/extension-runtime/platform-contract";
export type AppLaunchDialog = { launch: AppLaunch; action: "install" | "share" };
const backHandlers = new Map<string, () => Promise<boolean>>();
const backStates = new Map<string, boolean>();
let launchDialog: AppLaunchDialog | undefined;
const launchListeners = new Set<() => void>();
export const getLaunchDialog = () => launchDialog;
export function subscribeLaunchDialog(listener: () => void) {
  launchListeners.add(listener);
  return () => { launchListeners.delete(listener); };
}
export function setLaunchDialog(dialog: AppLaunchDialog | undefined) {
  launchDialog = dialog;
  for (const listener of launchListeners) listener();
}
export const getAppBackState = (token: string) => backStates.get(token);
export const setAppBackState = (token: string, enabled: boolean) => { backStates.set(token, enabled); };
export function registerAppBack(token: string, handler: () => Promise<boolean>) {
  backHandlers.set(token, handler);
  return () => {
    // A stale connection must not unregister its replacement.
    if (backHandlers.get(token) !== handler) return;
    backHandlers.delete(token);
    backStates.delete(token);
  };
}
export function requestAppBack(token?: string) { return token && backStates.get(token) ? backHandlers.get(token)?.() ?? Promise.resolve(false) : Promise.resolve(false); }
let installEvent: (Event & { prompt: () => Promise<void>; userChoice: Promise<{outcome:string}> }) | undefined;
if (typeof window !== "undefined") window.addEventListener("beforeinstallprompt", event => { event.preventDefault(); installEvent = event as typeof installEvent; });
export async function promptAppInstall(id: string) {
  if (location.pathname !== `/launch/${id}/` || !installEvent) return false;
  const event = installEvent; installEvent = undefined; await event.prompt(); return (await event.userChoice).outcome === "accepted";
}
export function currentLaunchId() { return location.pathname.match(/^\/launch\/([a-f0-9]{32})\/$/)?.[1]; }
export function browserCapabilities(base: PlatformCapabilities): PlatformCapabilities {
  const result = structuredClone(base);
  const badgeSupported = "setAppBadge" in navigator;
  result.capabilities.badge = { supported: badgeSupported, available: badgeSupported, reason: !badgeSupported ? currentInterfaceText()("badgeUnsupported") : undefined };
  result.capabilities.install = { supported: true, available: true, limits: { directPrompt: Boolean(installEvent && currentLaunchId()), requiresUserAction: true } };
  return result;
}
export async function updateBadge(count: number): Promise<BadgeResult> {
  const nav = navigator as Navigator & {setAppBadge?: (n:number) => Promise<void>; clearAppBadge?: () => Promise<void>};
  if (!nav.setAppBadge) return { status:"unsupported", reason:currentInterfaceText()("badgeUnsupported") };
  try { if (count) await nav.setAppBadge(count); else if (nav.clearAppBadge) await nav.clearAppBadge(); else await nav.setAppBadge(0); return {status:"updated"}; }
  catch (error) { return {status:"failed", reason: error instanceof Error ? error.message : String(error)}; }
}
