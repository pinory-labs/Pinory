import { getPinoryHostApi } from "./pinory-host.ts";

/** UI notification failure must not turn a completed business write into a failure. */
export function notifyAppDataChanged(appId: string, projectDir: string, sharedFiles = false): void {
  try { void getPinoryHostApi(appId, projectDir, "app").extensions.notifyDataChanged({ sharedFiles }).catch(() => {}); }
  catch { /* Also usable by standalone package tests without a host. */ }
}
