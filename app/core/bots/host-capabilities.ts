import type { ScopedExtensionHostPorts } from "../security/scoped-extension-host-api.ts";
import type { BotTaskPort } from "../../../resources/extension-runtime/bot-task-contract.ts";
import { z } from "zod";
import { isBundledInstallation } from "../builtin-trust.ts";
import type { ExtensionResource } from "../extension-discovery.ts";
import { BotPackageBrowser, type CredentialBrowserCall } from "./package-browser.ts";

export type BotHostCapabilityId = "browser" | "tasks";
export type BotHostCapabilityGrant = {
  id: BotHostCapabilityId;
  /** Workspace copy of the trusted provider package, present only when required. */
  packageDirectory?: string;
};
const grantSchema = z.discriminatedUnion("id", [
  z.strictObject({ id: z.literal("browser"), packageDirectory: z.string().regex(/^\/workspace\/package\/extensions\/extension-\d+$/) }),
  z.strictObject({ id: z.literal("tasks") }),
]);
export type BotHostCapabilitySource = {
  id: BotHostCapabilityId;
  packageFiles: readonly string[];
  revision: string;
};
export type BotHostCapabilityLease = {
  api: ScopedExtensionHostPorts;
  close?: () => void | Promise<void>;
};

type CapabilityContext = { signal: AbortSignal; tasks?: BotTaskPort; credentialWorkflow?: CredentialBrowserCall };
type BotHostCapabilityProvider = BotHostCapabilitySource & {
  supports: (resource: ExtensionResource) => boolean;
  open: (grant: BotHostCapabilityGrant, context: CapabilityContext) => BotHostCapabilityLease;
};

const bundled = (resource: ExtensionResource, id: string) =>
  isBundledInstallation(resource.kind, resource.manifest.id, resource.path) && resource.manifest.id === id;

/**
 * Host-owned capabilities are registered by capability, not by extension.
 * A normal Pi/MCP package needs no registration: it runs through the shared
 * Bot runtime and receives the same scoped Host API as every other package.
 * Only a capability implemented by Pinory itself needs a provider here.
 */
const providers: readonly BotHostCapabilityProvider[] = [
  {
    id: "browser",
    revision: "1",
    packageFiles: ["mcp/handlers.mjs"],
    supports: resource => bundled(resource, "pinory-browser"),
    open: (grant, { signal, credentialWorkflow }) => {
      if (!grant.packageDirectory) throw new Error("Bot 浏览器能力缺少受信任的运行包");
      const browser = new BotPackageBrowser(grant.packageDirectory, credentialWorkflow);
      const browserPort: ScopedExtensionHostPorts["browser"] = Object.freeze({
        call: (name, args, options) => browser.call(name, args, {
          ...options,
          signal: options?.signal ? AbortSignal.any([signal, options.signal]) : signal,
        }),
      });
      return { api: { browser: browserPort }, close: () => browser.close() };
    },
  },
  {
    id: "tasks",
    revision: "1",
    packageFiles: [],
    supports: resource => bundled(resource, "pinory-tasks"),
    open: (_grant, { tasks }) => {
      if (!tasks) throw new Error("Bot 任务能力没有绑定当前调用者");
      return { api: { botTasks: Object.freeze({ manage: tasks.manage }) } };
    },
  },
];

export function botHostCapabilitySources(resource: ExtensionResource): BotHostCapabilitySource[] {
  return providers.filter(provider => provider.supports(resource))
    .map(({ id, packageFiles, revision }) => ({ id, packageFiles, revision }));
}

/** Create one run-scoped provider set and share its ports with all loaded packages. */
export class BotHostCapabilityRuntime {
  private readonly leases: BotHostCapabilityLease[] = [];
  readonly api: Readonly<ScopedExtensionHostPorts>;

  constructor(grants: readonly BotHostCapabilityGrant[], context: CapabilityContext) {
    const ports: ScopedExtensionHostPorts = {};
    const seen = new Set<BotHostCapabilityId>();
    for (const grant of z.array(grantSchema).max(16).parse(grants)) {
      if (seen.has(grant.id)) throw new Error(`Bot 宿主能力重复授权：${grant.id}`);
      seen.add(grant.id);
      const provider = providers.find(candidate => candidate.id === grant.id);
      if (!provider) throw new Error(`Bot 宿主不支持能力：${grant.id}`);
      const lease = provider.open(grant, context);
      for (const key of Object.keys(lease.api) as (keyof ScopedExtensionHostPorts)[]) {
        if (ports[key] !== undefined) throw new Error(`Bot 宿主能力接口冲突：${String(key)}`);
        Object.assign(ports, { [key]: lease.api[key] });
      }
      this.leases.push(lease);
    }
    this.api = Object.freeze(ports);
  }

  async close() {
    const results = await Promise.allSettled(this.leases.splice(0).map(lease => lease.close?.()));
    const failure = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
    if (failure) throw failure.reason;
  }
}
