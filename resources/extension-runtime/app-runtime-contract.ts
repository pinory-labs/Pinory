export const APP_RUNTIME_CONTRACT_VERSION = "1.1" as const;

export const APP_RUNTIME_CAPABILITIES = [
  "viewport",
  "pauseResume",
  "wasm",
  "dedicatedWorker",
  "webgl2",
  "webgpu",
  "persistentBrowserStorage",
  "crossOriginIsolated",
] as const;

export type AppRuntimeCapability = typeof APP_RUNTIME_CAPABILITIES[number];
// A declaration selects the protocol the client actually speaks. Never infer
// compatibility from a numeric comparison or rewrite the installed manifest.
export const APP_RUNTIME_PROFILES = {
  "1.0": { capabilities: ["viewport", "pauseResume"], optional: false },
  [APP_RUNTIME_CONTRACT_VERSION]: { capabilities: APP_RUNTIME_CAPABILITIES, optional: true },
} as const;
export type AppRuntimeVersion = keyof typeof APP_RUNTIME_PROFILES;
export type AppRuntimeReasonCode =
  | "UNSUPPORTED_CONTRACT"
  | "UNKNOWN_CAPABILITY"
  | "BROWSER_UNSUPPORTED"
  | "HOST_POLICY_BLOCKED"
  | "OPAQUE_ORIGIN_STORAGE"
  | "CROSS_ORIGIN_ISOLATION_REQUIRED"
  | "DEVICE_UNAVAILABLE"
  | "REQUIRES_FRONTEND"
  | "PROBE_TIMEOUT";

export type AppRuntimeCapabilityState = {
  supported: boolean;
  available: boolean;
  reason?: string;
  reasonCode?: AppRuntimeReasonCode;
  limits?: Record<string, number | string | boolean>;
};

export type AppRuntimeSnapshot = {
  contractVersion: typeof APP_RUNTIME_CONTRACT_VERSION;
  adapter: "web";
  capabilities: Partial<Record<AppRuntimeCapability, AppRuntimeCapabilityState>>;
};

export type AppRuntimeDeclaration = {
  contractVersion: AppRuntimeVersion;
  preferred: "web"[];
  minimum: "web";
  requiredCapabilities: AppRuntimeCapability[];
  optionalCapabilities: AppRuntimeCapability[];
};

const APP_RUNTIME_REASON_CODES: readonly AppRuntimeReasonCode[] = [
  "UNSUPPORTED_CONTRACT", "UNKNOWN_CAPABILITY", "BROWSER_UNSUPPORTED", "HOST_POLICY_BLOCKED",
  "OPAQUE_ORIGIN_STORAGE", "CROSS_ORIGIN_ISOLATION_REQUIRED", "DEVICE_UNAVAILABLE", "REQUIRES_FRONTEND", "PROBE_TIMEOUT",
];

export function isAppRuntimeSnapshot(value: unknown): value is AppRuntimeSnapshot {
  if (!value || typeof value !== "object") return false;
  const snapshot = value as Record<string, unknown>;
  if (snapshot.contractVersion !== APP_RUNTIME_CONTRACT_VERSION || snapshot.adapter !== "web" || !snapshot.capabilities || typeof snapshot.capabilities !== "object") return false;
  const capabilities = snapshot.capabilities as Record<string, unknown>;
  return Object.entries(capabilities).every(([name, raw]) => {
    if (!APP_RUNTIME_CAPABILITIES.includes(name as AppRuntimeCapability)) return false;
    if (!raw || typeof raw !== "object") return false;
    const state = raw as Record<string, unknown>;
    if (typeof state.supported !== "boolean" || typeof state.available !== "boolean" || state.available && !state.supported) return false;
    if (state.reason !== undefined && typeof state.reason !== "string") return false;
    if (state.reasonCode !== undefined && !APP_RUNTIME_REASON_CODES.includes(state.reasonCode as AppRuntimeReasonCode)) return false;
    if (state.limits !== undefined && (!state.limits || typeof state.limits !== "object" || Object.values(state.limits as object).some(item => !["string", "number", "boolean"].includes(typeof item)))) return false;
    return true;
  });
}

export class UnsupportedAppRuntime extends Error {}

export type ViewContracts = Readonly<Record<string, { capabilities: readonly string[]; optional: boolean }>>;

export function parseAppRuntimeDeclaration(value: unknown, appId: string): AppRuntimeDeclaration {
  return validateRuntime(value, appId, APP_RUNTIME_PROFILES) as AppRuntimeDeclaration;
}

export function validateRuntime(value: unknown, appId: string, contracts: ViewContracts) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`App ${appId}: invalid runtime contract`);
  const input = value as Record<string, unknown>;
  const version = input.contractVersion;
  if (typeof version !== "string" || !Object.hasOwn(contracts, version)) {
    const requested = typeof version === "string" && /^\d{1,6}\.\d{1,6}$/.test(version) ? version : "?";
    throw new UnsupportedAppRuntime(`App ${appId}: unsupported runtime contract ${requested}; Pinory supports ${Object.keys(contracts).join(", ")}`);
  }
  const contractVersion = version;
  const profile = contracts[version]!;
  for (const key of Object.keys(input)) {
    if (!["contractVersion", "preferred", "minimum", "requiredCapabilities", "optionalCapabilities"].includes(key)) {
      throw new Error(`App ${appId}: unknown runtime option ${key}`);
    }
  }
  if (!profile.optional && Object.hasOwn(input, "optionalCapabilities"))
    throw new UnsupportedAppRuntime(`App ${appId}: runtime ${version} does not support optionalCapabilities`);
  const preferred = input.preferred ?? ["web"];
  if (!Array.isArray(preferred) || preferred.length === 0 || preferred.some(platform => platform !== "web") || new Set(preferred).size !== preferred.length) {
    throw new Error(`App ${appId}: invalid preferred runtime`);
  }
  const minimum = input.minimum ?? "web";
  if (minimum !== "web") throw new Error(`App ${appId}: unsupported minimum runtime`);

  const parseCapabilities = (name: "requiredCapabilities" | "optionalCapabilities") => {
    const raw = input[name] ?? [];
    if (!Array.isArray(raw) || raw.some(capability => !(profile.capabilities as readonly string[]).includes(capability))) {
      throw new UnsupportedAppRuntime(`App ${appId}: invalid ${name}; supported values are ${profile.capabilities.join(", ")}`);
    }
    if (new Set(raw).size !== raw.length) throw new Error(`App ${appId}: duplicate ${name}`);
    return [...raw] as string[];
  };
  const requiredCapabilities = parseCapabilities("requiredCapabilities");
  const optionalCapabilities = parseCapabilities("optionalCapabilities");
  const optional = new Set(optionalCapabilities);
  const conflict = requiredCapabilities.find(capability => optional.has(capability));
  if (conflict) throw new Error(`App ${appId}: runtime capability ${conflict} cannot be both required and optional`);
  return { contractVersion, preferred: [...preferred] as "web"[], minimum: "web", requiredCapabilities, optionalCapabilities };
}

export function missingRequiredRuntimeCapabilities(
  declaration: AppRuntimeDeclaration,
  snapshot: AppRuntimeSnapshot,
): Array<{ capability: AppRuntimeCapability; state: AppRuntimeCapabilityState }> {
  return declaration.requiredCapabilities.flatMap(capability => {
    const state = snapshot.capabilities[capability];
    return state?.available ? [] : [{ capability, state: state ?? { supported: false, available: false, reasonCode: "BROWSER_UNSUPPORTED" } }];
  });
}
