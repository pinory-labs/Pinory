import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { PinoryHostApi } from "../../../resources/extension-runtime/host-api-contract.ts";

type BrowserCall = PinoryHostApi["browser"]["call"];
export type CredentialBrowserCall = (args: unknown, signal: AbortSignal) => ReturnType<BrowserCall>;
type Runtime = {
  handleTool: (request: { name: string; arguments: Record<string, unknown> }, context: {
    signal?: AbortSignal;
    reportProgress?: NonNullable<Parameters<BrowserCall>[2]>["onprogress"];
  }) => ReturnType<BrowserCall>;
  shutdownBrowser: () => Promise<unknown>;
};

/**
 * The regular Browser package runs in the Bot's network/PID/mount namespace.
 * Its data context is supplied by the task SDK, never by the author project.
 */
export class BotPackageBrowser {
  private runtime?: Promise<Runtime>;
  private readonly directory: string;
  private readonly credentialWorkflow?: CredentialBrowserCall;
  constructor(directory: string, credentialWorkflow?: CredentialBrowserCall) {
    this.directory = directory;
    this.credentialWorkflow = credentialWorkflow;
  }

  readonly call: BrowserCall = async (name, args = {}, { signal, onprogress } = {}) => {
    signal?.throwIfAborted();
    if (name === "workflow_replay" && args.parameters && typeof args.parameters === "object" &&
      Object.values(args.parameters).some(value => value && typeof value === "object" && Object.hasOwn(value, "secretRef"))) {
      if (!this.credentialWorkflow || !signal) throw new Error("当前 Bot 没有可用的浏览器凭据授权");
      return this.credentialWorkflow(args, signal);
    }
    this.runtime ??= import(pathToFileURL(join(this.directory, "mcp", "handlers.mjs")).href);
    return (await this.runtime).handleTool({ name, arguments: args }, { signal, reportProgress: onprogress });
  };

  async close() {
    if (this.runtime) await (await this.runtime).shutdownBrowser();
  }
}
