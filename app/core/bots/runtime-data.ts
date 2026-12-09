import { ensureExtensionDataDirectory, type ExtensionKind } from "../../../resources/extension-runtime/extension-data.ts";
import { botRuntimeDataRoot } from "./workspace-contract.ts";

/** Bot writes its own private state; the author grant is a separate read-only layer. */
export function prepareBotExtensionData(id: string, kind: ExtensionKind, source?: string, root = botRuntimeDataRoot) {
  const directory = ensureExtensionDataDirectory(root, id, kind);
  return Object.freeze({ project: directory, default: directory, ...(source ? { globalDefaults: source } : {}) });
}
