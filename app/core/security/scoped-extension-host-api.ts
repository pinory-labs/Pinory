import { join } from "node:path";
import type { PinoryHostApi } from "../../../resources/extension-runtime/host-api-contract.ts";
import { parseChannelSlashCommand } from "../channel/slash-commands.ts";

type Identity = Pick<PinoryHostApi, "extensionId" | "extensionKind" | "cwd" | "data" | "path">;
type Binding = Identity & {
  paths?: PinoryHostApi["paths"];
  resource: ReturnType<PinoryHostApi["extensions"]["discoverResources"]>[number];
  config: ReturnType<PinoryHostApi["extensions"]["readConfigState"]>;
  signal?: AbortSignal;
};
type BoundFields = keyof Identity | "version" | "agentDir" | "paths";
export type ProjectExtensionHostPorts = Omit<PinoryHostApi, BoundFields | "botTasks">;
export type ScopedExtensionHostPorts = {
  [K in keyof ProjectExtensionHostPorts]?: K extends "capabilities" ? ProjectExtensionHostPorts[K] : Partial<ProjectExtensionHostPorts[K]>;
} & Pick<PinoryHostApi, "botTasks">;

class ExtensionHostAccessError extends Error {
  readonly code = "EXTENSION_HOST_ACCESS_DENIED";
  constructor(operation: string) {
    super(`扩展操作需要当前运行环境未开放的权限：${operation}（项目宿主权限）`);
  }
}

const denied = (operation: string) => () => { throw new ExtensionHostAccessError(operation); };
const reject = (operation: string) => async () => { throw new ExtensionHostAccessError(operation); };

/** The SDK has the same shape in every worker. An unbound operation fails
 * closed when called; simply reading a method never needs authority. */
const defaults = {
  services: { authorization: reject("services.authorization"), packages: reject("services.packages"),
    list: reject("services.list"), request: reject("services.request") },
  runtime: { context: reject("runtime.context") },
  sessions: { list: reject("sessions.list"), read: reject("sessions.read") },
  files: { sources: reject("files.sources"), upload: reject("files.upload"), request: reject("files.request"), path: reject("files.path") },
  collaboration: { start: reject("collaboration.start"), read: reject("collaboration.read"), dispatch: reject("collaboration.dispatch"),
    wait: reject("collaboration.wait"), cancel: reject("collaboration.cancel") },
  capabilities: reject("capabilities"),
  activity: { update: reject("activity.update"), list: reject("activity.list"), markRead: reject("activity.markRead"), cancel: reject("activity.cancel") },
  agent: { list: reject("agent.list"), capture: reject("agent.capture"), release: reject("agent.release"),
    start: reject("agent.start"), read: reject("agent.read"), cancel: reject("agent.cancel") },
  ai: { capture: reject("ai.capture"), generate: reject("ai.generate"), fork: reject("ai.fork") },
  locks: { acquire: reject("locks.acquire"), release: reject("locks.release") },
  background: { schedule: reject("background.schedule"), cancel: reject("background.cancel"), bindAccount: reject("background.bindAccount"),
    unbindAccount: reject("background.unbindAccount"), startService: reject("background.startService"),
    getServiceHandle: denied("background.getServiceHandle"), stopServices: reject("background.stopServices"), stopService: reject("background.stopService") },
  security: { enforceExecution: reject("security.enforceExecution"), runCommand: reject("security.runCommand"),
    startCommand: reject("security.startCommand"), connectMcp: reject("security.connectMcp") },
  browser: { call: reject("browser.call"), panel: reject("browser.panel"), openDisplay: reject("browser.openDisplay"),
    readDisplay: reject("browser.readDisplay"), writeDisplay: reject("browser.writeDisplay"), closeDisplay: reject("browser.closeDisplay") },
  interaction: { request: reject("interaction.request") },
  secrets: { unlock: reject("secrets.unlock") },
  channel: { dataDir: denied("channel.dataDir"), readNotificationTarget: denied("channel.readNotificationTarget"),
    writeNotificationTarget: denied("channel.writeNotificationTarget"), claimMessage: denied("channel.claimMessage"),
    messageKey: denied("channel.messageKey"), appendRun: denied("channel.appendRun"), registerNotifyHandler: denied("channel.registerNotifyHandler"),
    unregisterNotifyHandler: denied("channel.unregisterNotifyHandler"), sendNotification: reject("channel.sendNotification"),
    runTextReply: reject("channel.runTextReply"), runReply: reject("channel.runReply"), runCompact: reject("channel.runCompact"),
    resetSession: reject("channel.resetSession"), shutdownReplyWorkers: denied("channel.shutdownReplyWorkers"),
    getTurnContext: () => undefined, parseSlashCommand: parseChannelSlashCommand },
  extensions: { notifyDataChanged: reject("extensions.notifyDataChanged"), discoverResources: denied("extensions.discoverResources"),
    readManifest: denied("extensions.readManifest"), readConfigState: denied("extensions.readConfigState") },
} satisfies ProjectExtensionHostPorts;

export function createScopedExtensionHostApi(binding: Binding, ports: ScopedExtensionHostPorts): PinoryHostApi {
  const { extensionId, extensionKind, cwd, data, path, resource, config, signal } = binding;
  const paths = Object.freeze(binding.paths ?? { agentDir: join(cwd, ".pi"), globalModelsFile: join(cwd, ".pi", "models.json") });
  const ownPath = (left: string, right: string) => path.key(left) === path.key(right);
  const extensions: PinoryHostApi["extensions"] = {
    ...defaults.extensions,
    discoverResources(options) {
      signal?.throwIfAborted();
      if ((options.kind && options.kind !== extensionKind) || !ownPath(options.cwd, cwd) ||
        !ownPath(options.agentDir, paths.agentDir) || (!options.includeDisabled && !resource.enabled)) return [];
      return [resource];
    },
    readManifest(packagePath, kind = extensionKind) {
      signal?.throwIfAborted();
      if (kind !== extensionKind || !ownPath(packagePath, resource.path)) return defaults.extensions.readManifest();
      return resource.manifest;
    },
    readConfigState(projectDir, id, _manifest, kind = extensionKind) {
      signal?.throwIfAborted();
      if (kind !== extensionKind || id !== extensionId || !ownPath(projectDir, cwd)) return defaults.extensions.readConfigState();
      return config;
    },
    ...ports.extensions,
  };
  return Object.freeze({
    version: 1, extensionId, extensionKind, cwd, data: Object.freeze(data), path,
    agentDir: paths.agentDir, paths, extensions: Object.freeze(extensions),
    ...(ports.botTasks && { botTasks: ports.botTasks }),
    services: Object.freeze({ ...defaults.services, ...ports.services }),
    runtime: Object.freeze({ ...defaults.runtime, ...ports.runtime }),
    sessions: Object.freeze({ ...defaults.sessions, ...ports.sessions }),
    files: Object.freeze({ ...defaults.files, ...ports.files }),
    collaboration: Object.freeze({ ...defaults.collaboration, ...ports.collaboration }),
    capabilities: ports.capabilities ?? defaults.capabilities,
    activity: Object.freeze({ ...defaults.activity, ...ports.activity }),
    agent: Object.freeze({ ...defaults.agent, ...ports.agent }),
    ai: Object.freeze({ ...defaults.ai, ...ports.ai }),
    locks: Object.freeze({ ...defaults.locks, ...ports.locks }),
    background: Object.freeze({ ...defaults.background, ...ports.background }),
    security: Object.freeze({ ...defaults.security, ...ports.security }),
    browser: Object.freeze({ ...defaults.browser, ...ports.browser }),
    interaction: Object.freeze({ ...defaults.interaction, ...ports.interaction }),
    secrets: Object.freeze({ ...defaults.secrets, ...ports.secrets }),
    channel: Object.freeze({ ...defaults.channel, ...ports.channel }),
  });
}
