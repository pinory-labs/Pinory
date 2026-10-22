// Package-local notifications share the same disposable module graph as both
// transports. Ordinary HTTP requests do not import or initialize an MCP server.
import { notifyAppDataChanged } from "../../../extension-runtime/app-data-changed.ts";
const listeners = new Map<string, () => void>();
export function onCleanerChanged(projectDir: string, changed: () => void) { listeners.set(projectDir, changed); }
export function cleanerChanged(projectDir: string) {
  notifyAppDataChanged("pinory-disk-cleaner", projectDir);
  listeners.get(projectDir)?.();
}
