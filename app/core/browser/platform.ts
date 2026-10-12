/**
 * The Core browser platform contract.
 *
 * A Provider is a host capability that can create or attach a Chromium
 * session. Extension code chooses a Provider and supplies its own account,
 * Profile and fingerprint policy. Core validates the transport-facing
 * request, owns the process/session boundary, and does not interpret the
 * extension's browser workflow or business tool arguments.
 */

export type BrowserProviderKind = "chrome" | "fingerprint";
export type BrowserProfileRef = {
  /** Opaque identity owned by the requesting extension. */
  id: string;
  scope: "project" | "global";
};

export type BrowserViewport = {
  width: number;
  height: number;
};

export type BrowserSessionRequest = {
  provider: BrowserProviderKind;
  sessionId: string;
  profile?: BrowserProfileRef;
  url?: string;
  headed?: boolean;
  viewport?: BrowserViewport;
};

export type BrowserProviderDescriptor = {
  id: BrowserProviderKind;
  label: string;
  engine: "chromium";
  supportsProfiles: boolean;
  supportsAttachedCdp: boolean;
};

const providerDescriptors: readonly BrowserProviderDescriptor[] = [
  {
    id: "chrome",
    label: "Chrome",
    engine: "chromium",
    supportsProfiles: true,
    supportsAttachedCdp: true
  },
  {
    id: "fingerprint",
    label: "Fingerprint Chromium",
    engine: "chromium",
    supportsProfiles: true,
    supportsAttachedCdp: true
  }
];

export function browserProviderDescriptors(): readonly BrowserProviderDescriptor[] {
  return providerDescriptors;
}

export function browserProviderDescriptor(provider: BrowserProviderKind): BrowserProviderDescriptor {
  const descriptor = providerDescriptors.find((item) => item.id === provider);
  if (!descriptor) throw new Error(`Unsupported browser provider: ${String(provider)}`);
  return descriptor;
}

export function normalizeBrowserSessionRequest(value: unknown): BrowserSessionRequest {
  if (!isRecord(value)) throw new Error("Browser session request must be an object");
  const provider = value.provider;
  if (provider !== "chrome" && provider !== "fingerprint") throw new Error("Browser provider must be chrome or fingerprint");
  const sessionId = requireName(value.sessionId, "sessionId");
  const profile = value.profile === undefined ? undefined : normalizeProfile(value.profile);
  const url = value.url === undefined ? undefined : requireUrl(value.url);
  const viewport = value.viewport === undefined ? undefined : normalizeViewport(value.viewport);
  return {
    provider,
    sessionId,
    ...(profile ? { profile } : {}),
    ...(url ? { url } : {}),
    ...(typeof value.headed === "boolean" ? { headed: value.headed } : {}),
    ...(viewport ? { viewport } : {})
  };
}

function normalizeProfile(value: unknown): BrowserProfileRef {
  if (!isRecord(value)) throw new Error("Browser profile must be an object");
  const id = requireName(value.id, "profile.id");
  const scope = value.scope;
  if (scope !== "project" && scope !== "global") throw new Error("profile.scope must be project or global");
  return { id, scope };
}

function normalizeViewport(value: unknown): BrowserViewport {
  if (!isRecord(value) || typeof value.width !== "number" || typeof value.height !== "number"
    || !Number.isSafeInteger(value.width) || !Number.isSafeInteger(value.height)
    || value.width < 320 || value.width > 10000 || value.height < 240 || value.height > 10000) {
    throw new Error("Browser viewport must be an integer between 320x240 and 10000x10000");
  }
  return { width: value.width, height: value.height };
}

function requireName(value: unknown, field: string): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value)) throw new Error(`Invalid browser ${field}`);
  return value;
}

function requireUrl(value: unknown): string {
  if (typeof value !== "string" || value.length > 8192) throw new Error("Browser URL must be a string");
  try {
    const url = new URL(value);
    if (!["about:", "http:", "https:"].includes(url.protocol)) throw new Error("unsupported scheme");
    return url.toString();
  } catch {
    throw new Error("Browser URL must be a valid about, http, or https URL");
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
