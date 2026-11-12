// Normal browsing uses Google's official stable Chrome for Testing distribution
// (Chromium engine), independently of the Playwright used by host UI tests.
export const chromiumStableMetadataUrl = "https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json";
const targets = new Map([
  ["win32:x64", ["win64", "chrome.exe"]],
  ["win32:ia32", ["win32", "chrome.exe"]],
  ["linux:x64", ["linux64", "chrome"]],
  ["linux:arm64", ["linux-arm64", "chrome"]],
  ["darwin:x64", ["mac-x64", "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"]],
  ["darwin:arm64", ["mac-arm64", "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"]],
]);

export function chromiumTarget(platform = process.platform, arch = process.arch) {
  const target = targets.get(`${platform}:${arch}`);
  if (!target) return null;
  const [assetPlatform, executable] = target;
  return { platform, arch, assetPlatform, channel: "Stable", provider: "chrome-for-testing", executable: `chrome-${assetPlatform}/${executable}` };
}

export function chromiumBuild(platform, arch, version) {
  const target = chromiumTarget(platform, arch);
  if (!target) return null;
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(version)) throw new Error("Invalid stable browser version");
  const { assetPlatform } = target;
  return { ...target, version,
    url: `https://storage.googleapis.com/chrome-for-testing-public/${version}/${assetPlatform}/chrome-${assetPlatform}.zip` };
}

export function stableChromiumBuild(metadata, platform = process.platform, arch = process.arch) {
  const stable = metadata?.channels?.Stable;
  if (stable?.channel !== "Stable") throw new Error("Official browser metadata does not contain the Stable channel");
  const build = chromiumBuild(platform, arch, stable.version);
  if (!build) throw new Error(`Managed stable browser is unavailable for ${platform}-${arch}; use an installed system browser or an explicit browserPath`);
  const asset = stable.downloads?.chrome?.find(item => item.platform === build.assetPlatform);
  if (asset?.url !== build.url) throw new Error(`Official Stable browser download is unavailable or invalid for ${platform}-${arch}`);
  return build;
}
