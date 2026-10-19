import { ref } from "vue";
import type { AppLaunch, BadgeResult, PlatformCapabilities } from "../../../resources/extension-runtime/platform-contract";
const backHandlers = new Map<string, () => Promise<boolean>>();
export const appBackStates = ref<Record<string, boolean>>({});
export function registerAppBack(token: string, handler: () => Promise<boolean>) { backHandlers.set(token, handler); return () => { backHandlers.delete(token); delete appBackStates.value[token]; }; }
export function requestAppBack(token?: string) { return token && appBackStates.value[token] ? backHandlers.get(token)?.() ?? Promise.resolve(false) : Promise.resolve(false); }
export const launchDialog = ref<{ launch: AppLaunch; action: "install" | "share" }>();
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
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
  const permitted = !ios || typeof Notification !== "undefined" && Notification.permission === "granted";
  result.capabilities.badge = { supported: badgeSupported, available: badgeSupported && permitted, reason: !badgeSupported ? "此浏览器不支持桌面角标" : !permitted ? "请先在提醒面板中开启桌面角标" : undefined };
  result.capabilities.install = { supported: true, available: true, limits: { directPrompt: Boolean(installEvent && currentLaunchId()), requiresUserAction: true } };
  return result;
}
export async function updateBadge(count: number): Promise<BadgeResult> {
  const nav = navigator as Navigator & {setAppBadge?: (n:number) => Promise<void>; clearAppBadge?: () => Promise<void>};
  if (!nav.setAppBadge) return { status:"unsupported", reason:"此浏览器不支持桌面角标" };
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
  if (ios && (typeof Notification === "undefined" || Notification.permission !== "granted")) return {status:"not-enabled", reason:"尚未开启通知权限"};
  try { if (count) await nav.setAppBadge(count); else if (nav.clearAppBadge) await nav.clearAppBadge(); else await nav.setAppBadge(0); return {status:"updated"}; }
  catch (error) { return {status:"failed", reason: error instanceof Error ? error.message : String(error)}; }
}
