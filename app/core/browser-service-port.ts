import type { PinoryHostApi } from "../../resources/extension-runtime/host-api-contract.ts";

export interface BrowserServicePort {
  forExtension(projectDir: string, extensionId: string, extensionKind: "app" | "plugin"): PinoryHostApi["browser"];
  stop(projectDir?: string, preservePendingStarts?: boolean): Promise<void>;
  revoke(projectDir: string, extensionId: string, extensionKind: "app" | "plugin"): Promise<void>;
}

let implementation: BrowserServicePort | undefined;
const unavailable: BrowserServicePort = {
  forExtension() { throw new Error("Browser service is unavailable in this host"); },
  async stop() {},
  async revoke() {}
};

/** Installed by the host composition root, never by an extension. */
export function installBrowserService(port: BrowserServicePort): void { implementation = port; }
export function browserService(): BrowserServicePort {
  return implementation ?? unavailable;
}
