import { normalizeViewport } from "./storage.mjs";

// A Profile has one physical process. Compare its effective launch contract,
// not the account record (timestamps and captured probe data are not flags).
export function browserLaunchSettings(account, options, running, defaultHeaded) {
  const mode = options.mode ?? account?.mode ?? "chrome";
  const fingerprint = mode === "fingerprint";
  if (mode === "obscura" && options.headed === true) throw new Error("Obscura runs headless; use the Browser panel to view it");
  const surfaces = new Set(fingerprint ? account?.disableSpoofing ?? ["canvas"] : []);
  if (fingerprint && account?.gpuMode === "real") surfaces.add("gpu");
  return {
    accountId: account?.id ?? null,
    accountScope: account?.accountScope ?? null,
    profileName: account?.profileName ?? null,
    mode,
    headed: mode === "obscura" ? false : options.headed ?? running?.headed ?? defaultHeaded(),
    viewport: normalizeViewport(options.viewport ?? running?.viewport ?? account?.viewport),
    browserPath: account?.browserPath ?? null,
    proxyServer: account?.proxyServer ?? null,
    proxyRef: account?.proxyRef ?? null,
    locale: account?.locale ?? null,
    timezone: account?.timezone ?? null,
    fingerprintSeed: fingerprint || mode === "obscura" ? account?.fingerprintSeed ?? null : null,
    ...(mode === "obscura" ? { obscuraProfile: account?.obscuraProfile ?? null, obscuraStealth: account?.obscuraStealth ?? true,
      obscuraPlatform: account?.obscuraPlatform ?? null, obscuraUserAgent: account?.obscuraUserAgent ?? null,
      obscuraGeolocation: account?.obscuraGeolocation ?? null } : {}),
    fingerprintPlatform: fingerprint ? account?.fingerprintPlatform ?? (process.platform === "linux" ? "linux" : "windows") : null,
    hardwareConcurrency: fingerprint ? account?.hardwareConcurrency ?? null : null,
    disableSpoofing: [...surfaces].sort(),
    // Domain policy remains part of identity compatibility even though it is
    // enforced by tools, rather than passed as a Chromium command-line flag.
    allowedDomains: [...new Set(account?.allowedDomains ?? [])].sort()
  };
}

export function readLaunchSettings(signature) {
  return signature ? JSON.parse(signature) : undefined;
}

const visibleFields = new Set(["mode", "headed", "viewport", "locale", "timezone", "fingerprintPlatform", "hardwareConcurrency", "disableSpoofing", "interactionMode"]);
export function launchSettingsDifferences(running, requested) {
  return Object.keys(requested).filter(field => JSON.stringify(running?.[field]) !== JSON.stringify(requested[field])).map(field => ({
    field,
    ...(visibleFields.has(field) ? { running: running?.[field] ?? null, requested: requested[field] } : {})
  }));
}

export function launchSettingsConflict(code, session, running, requested) {
  const differences = launchSettingsDifferences(running, requested);
  const detail = differences.map(item => "running" in item
    ? `${item.field}: ${JSON.stringify(item.running)} -> ${JSON.stringify(item.requested)}` : `${item.field}: changed`).join("; ");
  return Object.assign(new Error(`browser ${code === "BROWSER_PROFILE_CONFIGURATION_MISMATCH" ? "Profile" : "session"} is already running with different launch settings (${detail})`), {
    code, session, launchSettingsDifferences: differences
  });
}
