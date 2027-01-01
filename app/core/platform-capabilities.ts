import { PLATFORM_CAPABILITIES, PLATFORM_VERSION, type PlatformCapabilities } from "../../resources/extension-runtime/platform-contract.ts";
import { localBinaryStorage } from "./security/local-binary-storage.ts";
export function platformCapabilities(frontend = false): PlatformCapabilities {
  const capabilities = Object.fromEntries(PLATFORM_CAPABILITIES.map(name => [name, { supported: true, available: true }])) as PlatformCapabilities["capabilities"];
  capabilities.files.limits = { documentPreview: frontend, managedBinary: frontend && Boolean(localBinaryStorage()) };
  capabilities.fileSharing.limits = { maxBytes: 15 * 1024 * 1024, retentionMs: 300000 };
  capabilities.agent.limits = { temporaryResultRetentionMs: 900000, toolDetailsMaxChars: 16384 };
  capabilities.navigation.limits = { launchDataMaxBytes: 8192 };
  for (const name of ["layout", "navigation", "launch", "files", "fileSharing", "badge", "install", "theme"] as const) {
    capabilities[name].available = frontend;
    if (!frontend) capabilities[name].reason = "此操作需要打开应用界面";
  }
  return { version: PLATFORM_VERSION, capabilities };
}
