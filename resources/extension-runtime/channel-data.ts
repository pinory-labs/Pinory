import { join } from "node:path";
import { extensionDataPath, type ExtensionKind } from "./extension-data.ts";

/** Shared path contract for notification targets published by channel providers. */
export function channelDataPath(projectDir: string, extensionId: string, channelId: string, kind: ExtensionKind = "plugin"): string {
  const segment = channelId.replace(/[^a-zA-Z0-9_.-]/g, "_").slice(0, 160);
  if (!segment || segment === "." || segment === "..") throw new Error("Invalid channel identity");
  return join(extensionDataPath(projectDir, extensionId, kind), segment);
}
