import { probeRendering } from "../lib/rendering-probe.mjs";

export const obscuraProfiles = ["Windows", "macOS"].flatMap((label, group) =>
  [143, 144, 145, 146].map((major, offset) => ({
    id: group * 4 + offset, platform: group === 0 ? "windows" : "macos", major, label: `${label} · Chrome ${major}`,
  })));

export function matchObscuraProfile(environment) {
  const major = Number(/\b(?:Chrome|Chromium)\/(\d+)/.exec(environment.userAgent)?.[1]);
  if (!Number.isFinite(major)) return undefined;
  const compatible = obscuraProfiles.filter(profile => profile.platform === environment.fingerprintPlatform);
  return compatible.reduce((best, next) =>
    !best || Math.abs(next.major - major) < Math.abs(best.major - major) ? next : best, undefined);
}

/** User-triggered local inspection. No network, permissions prompt or persistent tracking. */
export function detectClientEnvironment({ navigator = globalThis.navigator, screen = globalThis.screen, devicePixelRatio = globalThis.devicePixelRatio, document = globalThis.document } = {}) {
  const platform = navigator.userAgentData?.platform || navigator.platform || "";
  const fingerprintPlatform = /android|iphone|ipad/i.test(navigator.userAgent) ? undefined
    : /win/i.test(platform) ? "windows" : /mac/i.test(platform) ? "macos" : /linux/i.test(platform) ? "linux" : undefined;
  return {
    rendering: probeRendering(document),
    locale: navigator.language || "en-US",
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    userAgent: navigator.userAgent,
    platform,
    fingerprintPlatform,
    cores: navigator.hardwareConcurrency,
    memoryGiB: navigator.deviceMemory,
    screen: { width: screen.width, height: screen.height, pixelRatio: devicePixelRatio || 1 },
    viewport: {
      width: Math.max(320, Math.min(7680, Math.round(screen.availWidth || screen.width))),
      height: Math.max(240, Math.min(4320, Math.round(screen.availHeight || screen.height))),
    },
  };
}
