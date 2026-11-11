import { createFilePaths, extensionDataReferenceMounts } from "../../resources/extension-runtime/file-paths.ts";
import { getBackgroundServiceHandle, startBackgroundService, stopBackgroundService, stopBackgroundServices } from "./background-service-host.ts";
import { appendChannelRun, channelDataDir, channelMessageKey, claimMessageForProcessing, parseChannelSlashCommand, readChannelNotificationTarget, registerChannelNotifyHandler, resetChannelSession, runChannelReply, runChannelCompact, runChannelTextReply, sendChannelNotification, shutdownChannelReplyWorkers, unregisterChannelNotifyHandler, writeChannelNotificationTarget } from "./channel/index.ts";
import { getChannelTurnContext } from "./channel/context.ts";
import { isSameOrInsideDirectory, pathKey } from "./path-utils.ts";
import { agentDir, globalModelsFile } from "./paths.ts";
import { discoverExtensionResources, extensionConfigState } from "./extension-discovery.ts";
import { findExtensionResource, indexedExtensionResources } from "./extension-index.ts";
import type { ExtensionKind } from "../shared/extension-runtime.ts";


import { currentSecurityContext } from "./security/context.ts";
import { workspaceAccess } from './workspace-access.ts';
import { parseSharedFileReference } from '../../resources/extension-runtime/file-references.mjs';
import { readProjectRuntimeSettings } from './project-settings.ts';
import { createExtensionAuthorizer } from "./extension-authorization.ts";
import { ExecutionRunner } from "./security/runner.ts";
import { getSecurityRuntime } from "./security/runtime.ts";

import { createMcpConnection } from "./mcp-client.ts";
import { createExtensionDataDirectories } from "./extension-data-context.ts";

import { secretUnlocks } from "./secret-unlock.ts";
import { listProjects } from "./project-store.ts";
import { randomUUID } from "node:crypto";
import { extensionExecutionRequest, prepareExtensionCommand } from "./extension-environment.ts";
import { readRuntimeEnvironment } from "./plugin-manifest.ts";
import { userInputs } from "./user-input.ts";

import { platformCapabilities } from "./platform-capabilities.ts";
import { notifyExtensionDataChanged } from "./extension-data-events.ts";
import { updatePlatformActivity, listPlatformActivity, markPlatformActivityRead, cancelPlatformActivity } from "./platform-activity.ts";
import type { PlatformOwner } from "../../resources/extension-runtime/platform-contract.ts";



import type { PinoryHostApi, PinoryHostApiRegistry } from '../../resources/extension-runtime/host-api-contract.ts';
export type { PinoryHostApi, PinoryHostApiRegistry, ExtensionProjectServiceStartRequest, ExtensionProjectServiceStopRequest, ExtensionServerApiRequest, ExtensionServerApiHandler, SecurityCommandRequest, SecurityCommandResult, SecurityCommandHandle } from '../../resources/extension-runtime/host-api-contract.ts';

declare global {
  var __pinoryExtensionHostApi: PinoryHostApiRegistry | undefined;
}


export function installExtensionHostApi(): void {
  globalThis.__pinoryExtensionHostApi = {
    get: createExtensionHostApi
  };
}

export function createExtensionHostApi(options: { extensionId: string; cwd?: string; extensionKind?: ExtensionKind }): PinoryHostApi {
  const cwd = options.cwd ?? process.cwd();
  const extensionKind = options.extensionKind ?? "plugin";
  const authorizeExtensionExecution = createExtensionAuthorizer({ cwd, agentDir, extensionId: options.extensionId, extensionKind });
  const available = () => {
    const resource = findExtensionResource({ cwd, agentDir, kind: extensionKind, id: options.extensionId });
    if (!resource || resource.error) throw new Error("Extension unavailable");
    return resource;
  };
  const ownWork = async (id: string) => {
    available(); let work: import("./extension-ai.ts").ExtensionWork;
    try { work = (await import("./extension-ai.ts")).readExtensionWork(cwd, id); }
    catch (error) { const saved = await (await import("./extension-background.ts")).readBackgroundAgentReceipt({ projectDir: cwd, extensionId: options.extensionId, extensionKind }, id); if (!saved) throw error; work = saved; }
    if (work.extensionId !== options.extensionId || work.extensionKind !== extensionKind) throw new Error("Agent work belongs to another extension"); return work;
  };
  const activityOwner = (): PlatformOwner => {
    available();
    const project = listProjects().find(item => pathKey(item.path) === pathKey(cwd));
    if (!project) throw new Error("工作所属项目已不存在");
    return {projectId:project.id,packageId:options.extensionId,kind:extensionKind};
  };
  const extensionFilePaths = () => {
    const resource = available();
    const data = createExtensionDataDirectories({ projectDir: cwd, extensionId: options.extensionId, extensionKind });
    const scopes = new Set(resource.manifest.dataScopes ?? ["project"]);
    const mounts = ["project", "global", "system", "globalDefaults", "systemDefaults"]
      .filter(scope => (scope.endsWith("Defaults") || scopes.has(scope as "project" | "global" | "system")) && data[scope as keyof typeof data])
      .map(scope => ({ source: data[scope as keyof typeof data]!, target: data[scope as keyof typeof data]! }));
    const referencedMounts = extensionDataReferenceMounts(mounts, data, extensionKind, options.extensionId);
    return createFilePaths({ projectDir: cwd, executionProjectDir: cwd, mounts: referencedMounts });
  };
  async function ownCollaboration() {
    const resource=available(),owner=activityOwner();
    const { defaultProjectAgentId } = await import("./project-agents.ts");
    return {manager:(await import("./collaboration.ts")).collaborationManager,caller:{projectId:owner.projectId,agentId:currentSecurityContext()?.agentId ?? defaultProjectAgentId(cwd),sessionId:`extension:${options.extensionId}`,source:{kind:extensionKind as "app"|"plugin",id:options.extensionId},installation:resource.path}};
  }
  function assertBackgroundTaskContext(task: import("../shared/collaboration.ts").CollaborationTask) {
    if(!currentSecurityContext()?.background)return;
    // A foreground task cannot be silently moved to a background execution.
    if(!task.background)throw new Error("这是前台创建的合作任务；后台计划应使用自己的参与者创建任务");
  }
  const inferenceInAgent = async <T>(agentId: string | undefined, run: () => Promise<T>) => {
    if (!agentId) return run();
    const {inProjectAgent} = await import("./project-agents.ts"); return inProjectAgent(cwd,agentId,run);
  };
  const authorizeHistory=async (query: {agentId:string}) => {
    if(!query||typeof query.agentId!=="string"||!query.agentId)throw new Error("必须指定 Agent");
    available();await authorizeExtensionExecution({projectDir:cwd,source:extensionKind,capability:"agent-invoke",operation:"sessions.history",resource:query.agentId});
  };
  const api: PinoryHostApi = {
    runtime: { context: async () => {
      available(); const {currentProjectAgent} = await import("./agent-context.ts");
      const context=currentSecurityContext(),agent=currentProjectAgent(cwd);
      return {projectId:activityOwner().projectId,agentId:context?.agentId??agent?.agentId,sessionId:context?.sessionId};
    } },
    sessions: {
      list: async query => {await authorizeHistory(query); return (await import("./extension-session-history.ts")).listExtensionHistory(cwd,query);},
      read: async query => {await authorizeHistory(query); return (await import("./extension-session-history.ts")).readExtensionHistory(cwd,query);},
    },
    files: {
      sources: async input => {
        available();
        const context = currentSecurityContext();
        return (await import('./file-source-management.ts')).manageAuthorizedFileSources(cwd,input,authorizeExtensionExecution,{source:extensionKind,extensionId:options.extensionId,signal:context?.signal});
      },
      upload: async input => {
        void api.data; const resource=available();
        const context=currentSecurityContext();
        const signal=context?.signal&&input.signal?AbortSignal.any([context.signal,input.signal]):context?.signal??input.signal;
        return (await import('./workspace-files.ts')).uploadWorkspaceFile(cwd,{...input,signal},authorizeExtensionExecution,{source:extensionKind,extensionId:options.extensionId,extensionKind,extensionAgentDir:agentDir,extensionInstallationScope:resource.scope,extensionDataScopes:resource.manifest.dataScopes??['project'],chain:[...(context?.chain??[{kind:'project' as const,id:cwd}]),{kind:extensionKind,id:options.extensionId}]});
      },
      path: async input => {
        if (!input || (input.direction !== "native" && input.direction !== "reference") || !Array.isArray(input.paths)
          || input.paths.length > 1000 || input.paths.some(path => typeof path !== "string")) throw new Error("Invalid extension file path request");
        const paths = extensionFilePaths();
        return { paths: await Promise.all(input.paths.map(async path => {
          if (parseSharedFileReference(path) && input.direction === 'native') {
            available();
            if (readProjectRuntimeSettings(cwd).executionMode !== 'host-unrestricted')
              throw Object.assign(new Error('Native shared paths must be requested from the bound execution'), { code: 'SOURCE_UNSUPPORTED' });
            const original = workspaceAccess.resolveFileReference(cwd, path, true);
            await authorizeExtensionExecution({ projectDir: cwd, source: extensionKind, extensionId: options.extensionId, extensionKind,
              capability: 'file-read', resourceKind: 'path', resource: original, operation: 'files.path.native' });
            return original;
          }
          if (input.direction === 'reference' && readProjectRuntimeSettings(cwd).executionMode === 'host-unrestricted') {
            const hostPath = paths.hostPath(path);
            return workspaceAccess.fileReference(cwd, hostPath, { extensionId: options.extensionId, extensionKind });
          }
          const hostPath = paths.hostPath(path);
          return input.direction === "native" ? paths.nativePath(hostPath) : paths.referencePath(hostPath);
        })) };
      },
      request: async input => {
      void api.data;
      const resource=available();
      return (await import("./workspace-files.ts")).workspaceFiles(cwd,input,authorizeExtensionExecution,{source:extensionKind,extensionId:options.extensionId,extensionKind,extensionAgentDir:agentDir,extensionInstallationScope:resource.scope,extensionDataScopes:resource.manifest.dataScopes??["project"],chain:[...(currentSecurityContext()?.chain??[{kind:"project" as const,id:cwd}]),{kind:extensionKind,id:options.extensionId}]});
    } },
    collaboration: {
      start: async input => {const {manager,caller}=await ownCollaboration();const task=await manager.create(caller,{agents:input.agents},input.messageId,input.instruction);assertBackgroundTaskContext(task);return task;},
      read: async id => {const {manager,caller}=await ownCollaboration();const task=manager.read(id,caller.projectId);manager.assertCaller(task,caller);return task;},
      dispatch: async (id,assignments) => {const {manager,caller}=await ownCollaboration();const task=manager.read(id,caller.projectId);manager.assertCaller(task,caller);assertBackgroundTaskContext(task);return manager.dispatch(id,caller,assignments,currentSecurityContext()?.signal);},
      cancel: async (id,branchId) => {const {manager,caller}=await ownCollaboration();manager.assertCaller(manager.read(id,caller.projectId),caller);return manager.cancel(id,branchId,caller.projectId);}
    },
    capabilities: async () => { available(); return platformCapabilities(); },
    activity: {
      update: async (item, controls) => {
        const owner = activityOwner();
        if (item.agentWorkId) await ownWork(item.agentWorkId);
        return updatePlatformActivity(cwd, owner, item, controls?.onCancel);
      },
      list: async () => { const owner = activityOwner(); return listPlatformActivity([{ id: owner.projectId, path: cwd }]).filter(item => item.packageId === owner.packageId && item.kind === owner.kind); },
      markRead: async key => markPlatformActivityRead(cwd, key, activityOwner()),
      cancel: async key => cancelPlatformActivity(cwd, key, activityOwner()),
    },
    version: 1,
    extensionId: options.extensionId,
    extensionKind,
    cwd,
    get data() { return createExtensionDataDirectories({ projectDir: cwd, extensionId: options.extensionId, extensionKind }); },
    interaction: { request: async value => {
      available();
      const project = listProjects().find(item => pathKey(item.path) === pathKey(cwd));
      if (!project) throw new Error("Input request project is unavailable");
      const context = currentSecurityContext();
      if (value.sessionId && context?.sessionId && value.sessionId !== context.sessionId) throw new Error("Input request belongs to another session");
      return userInputs.request({ projectId: project.id, projectDir: cwd, extensionId: options.extensionId, extensionKind, sessionId: context?.sessionId ?? value.sessionId }, value, { signal: value.signal ?? context?.signal });
    } },
    secrets: { unlock: async value => {
      const resource = available();
      if (!/^[a-z][a-z0-9-]{0,63}$/.test(value.scope)) throw new Error("Invalid Secret Provider unlock scope");
      if (resource?.manifest.secretProvider?.provider !== value.provider) throw new Error("Extension does not own this Secret Provider");
      const project = listProjects().find(item => pathKey(item.path) === pathKey(cwd));
      if (!project) throw new Error("Secret unlock project is unavailable");
      const context = currentSecurityContext();
      if (value.sessionId && context?.sessionId && value.sessionId !== context.sessionId) throw new Error("Secret unlock belongs to another session");
      await secretUnlocks().wait({ key: randomUUID(), projectId: project.id, projectPath: cwd, pluginId: options.extensionId,
        sessionId: value.sessionId ?? context?.sessionId, provider: value.provider, target: { scope: value.scope }, timeoutMs: value.timeoutMs }, value.signal ?? context?.signal);
    } },
    ai: { capture: async value => {
      available();
      const { enableSnapshotCapture } = await import("./outbound-snapshot.ts");
      const { getRpcSession } = await import("./rpc-manager.ts");
      const session = getRpcSession(value.sessionId);
      if (!session || pathKey(session.inner.sessionManager.getCwd()) !== pathKey(cwd)) throw new Error("Session unavailable in this project");
      enableSnapshotCapture(cwd, value.sessionId, value.enabled);
    }, generate: async value => {
      available();
      const { generateExtensionText } = await import("./extension-ai.ts");
      return inferenceInAgent(value.agentId,()=>generateExtensionText(cwd, value, async url => { await authorizeExtensionExecution({ projectDir: cwd, source: extensionKind, capability: "agent-invoke", operation: "ai.generate", resourceKind: "network", resource: url, networkHost: url, signal: value.signal }); }));
    }, fork: async value => {
      available();
      const { inferFromSnapshot } = await import("./outbound-snapshot.ts");
      return inferenceInAgent(value.agentId,()=>inferFromSnapshot(cwd, value, async url => { await authorizeExtensionExecution({ projectDir: cwd, source: extensionKind,
        capability: "agent-invoke", operation: "ai.fork", resourceKind: "network", resource: url, networkHost: url, signal: value.signal }); }));
    } },
    agent: {
      list: async () => { available(); return (await import("./project-agents.ts")).listProjectAgents(cwd); },
      capture: async (value = {}) => { available(); return (await import("./extension-ai.ts")).captureExtensionOrigin({ ...value, projectDir: cwd, extensionId: options.extensionId, extensionKind }); },
      release: async id => { available(); (await import("./extension-ai.ts")).releaseExtensionOrigin({ projectDir: cwd, extensionId: options.extensionId, extensionKind }, id); },
      start: async value => {
        available(); const owner = { projectDir: cwd, extensionId: options.extensionId, extensionKind };
        const request = { ...owner, agentId: value.agentId, text: value.text, sessionId: value.sessionId, createSession: value.createSession, originId: value.originId,
          context: value.context, session: value.session, output: value.output, tools: value.tools, background: value.background };
        if (value.background) {
          const context = currentSecurityContext();
          if (!context?.background || !context.taskId || pathKey(context.projectDir) !== pathKey(cwd)) throw new Error("Durable Agent steps require a scheduled execution");
          return (await import("./extension-background.ts")).startBackgroundAgent(owner, context.taskId, request, value.onUpdate);
        }
        return (await import("./extension-ai.ts")).startExtensionWork(request, value.onUpdate);
      },
      read: ownWork,
      cancel: async id => { const work = await ownWork(id); return ["completed", "failed", "cancelled"].includes(work.status) ? work : (await import("./extension-ai.ts")).cancelExtensionWork(cwd, id); }
    },
    agentDir,
    paths: {
      agentDir,
      globalModelsFile
    },
    background: {
      schedule: async value => { available(); const { scheduleExtensionBackground } = await import("./extension-background.ts"); return scheduleExtensionBackground({ projectDir: cwd, extensionId: options.extensionId, extensionKind }, value); },
      cancel: async value => { available(); const { cancelExtensionBackground } = await import("./extension-background.ts"); await cancelExtensionBackground({ projectDir: cwd, extensionId: options.extensionId, extensionKind }, value); },
      bindAccount: async value => { available(); const { bindExtensionAccount } = await import("./extension-background.ts"); return bindExtensionAccount({ projectDir: cwd, extensionId: options.extensionId, extensionKind }, value); },
      unbindAccount: async value => { available(); const { unbindExtensionAccount } = await import("./extension-background.ts"); await unbindExtensionAccount({ projectDir: cwd, extensionId: options.extensionId, extensionKind }, value); },
      startService: value => startBackgroundService({ ...value, cwd, pluginId: options.extensionId, extensionKind }),
      getServiceHandle: value => getBackgroundServiceHandle({ ...value, cwd, pluginId: options.extensionId, extensionKind }),
      stopServices: value => stopBackgroundServices({ ...value, cwd, pluginId: options.extensionId, extensionKind }),
      stopService: value => stopBackgroundService({ ...value, cwd, pluginId: options.extensionId, extensionKind })
    },
    locks: {
      acquire: async (key, value) => { available(); const { acquireExtensionLock } = await import("./extension-resource-locks.ts");
        return acquireExtensionLock(JSON.stringify([pathKey(cwd), extensionKind, options.extensionId]), key, value?.signal, value?.wait); },
      release: async lease => { const { releaseExtensionLock } = await import("./extension-resource-locks.ts");
        releaseExtensionLock(lease, JSON.stringify([pathKey(cwd), extensionKind, options.extensionId])); }
    },
    security: {
      enforceExecution: async (request) => { await authorizeExtensionExecution({ ...request, projectDir: request.projectDir ?? cwd }); },
      runCommand: async (request) => {
        const projectDir = request.projectDir ?? cwd;
        let authorization = await authorizeExtensionExecution({
          projectDir,
          capability: "command-execute",
          source: extensionKind,
          operation: request.operation ?? "plugin.command",
          resourceKind: "command",
          command: [request.executable, ...(request.arguments ?? []).map(value => JSON.stringify(value))].join(" "),
          background: request.background,
          sessionId: request.sessionId,
          taskId: request.taskId,
          signal: request.signal,
          constraints: {
            ...request.constraints,
            ...(request.timeoutMs === undefined ? {} : { timeoutMs: request.timeoutMs }),
            ...(request.maxOutputBytes === undefined ? {} : { maxOutputBytes: request.maxOutputBytes }),
            cwd: request.cwd ?? request.constraints?.cwd,
            roots: request.constraints?.roots
          }
        });
        createExtensionDataDirectories({ projectDir, extensionId: options.extensionId, extensionKind });
        const prepared = await prepareExtensionCommand({ projectDir, extensionId: options.extensionId, extensionKind,
          command: request.executable, args: request.arguments, cwd: request.cwd, env: request.env,
          environment: request.environment ? readRuntimeEnvironment(request.environment) : undefined, authorization, signal: request.signal });
        return await new ExecutionRunner(getSecurityRuntime(projectDir).broker).run(
          extensionExecutionRequest(prepared, { stdin: request.stdin, signal: request.signal }));
      },
      startCommand: async (request) => {
        const projectDir = request.projectDir ?? cwd;
        const constraints = {
          ...request.constraints,
          ...(request.timeoutMs === undefined ? {} : { timeoutMs: request.timeoutMs }),
          ...(request.maxOutputBytes === undefined ? {} : { maxOutputBytes: request.maxOutputBytes }),
          cwd: request.cwd ?? request.constraints?.cwd,
          roots: request.constraints?.roots
        };
        let authorization = await authorizeExtensionExecution({
          projectDir,
          capability: "command-execute",
          source: extensionKind,
          operation: request.operation ?? "plugin.command.start",
          resourceKind: "command",
          command: [request.executable, ...(request.arguments ?? []).map(value => JSON.stringify(value))].join(" "),
          background: request.background,
          sessionId: request.sessionId,
          taskId: request.taskId,
          signal: request.signal,
          constraints
        });
        createExtensionDataDirectories({ projectDir, extensionId: options.extensionId, extensionKind });
        const prepared = await prepareExtensionCommand({ projectDir, extensionId: options.extensionId, extensionKind,
          command: request.executable, args: request.arguments, cwd: request.cwd, env: request.env,
          environment: request.environment ? readRuntimeEnvironment(request.environment) : undefined, authorization, signal: request.signal });
        const managed = await new ExecutionRunner(getSecurityRuntime(projectDir).broker).start(
          extensionExecutionRequest(prepared, { stdin: request.stdin, signal: request.signal }));
        return {
          pid: managed.processPid ?? managed.child.pid,
          stdin: managed.child.stdin,
          stdout: managed.child.stdout,
          stderr: managed.child.stderr,
          terminate: managed.terminate,
          cleanup: managed.cleanup
        };
      },
      connectMcp: async (config, callOptions) => {
        const projectDir = callOptions?.projectDir ?? cwd;
        if (pathKey(projectDir) !== pathKey(cwd)) throw new Error("Extension host API is bound to its project");
        return createMcpConnection(config, undefined, {
          extensionKind, extensionId: options.extensionId,
          projectDir,
          sessionId: callOptions?.sessionId,
          taskId: callOptions?.taskId,
          constraints: callOptions?.constraints,
          authorize: authorizeExtensionExecution
        });
      }
    },
    browser: { call: async (name, args, callOptions) => {
      const { browserCall } = await import("../builtin-apps/browser/service.ts");
      const context = currentSecurityContext();
      if (callOptions?.sessionId && context?.sessionId && callOptions.sessionId !== context.sessionId) throw new Error("Browser call belongs to another session");
      return browserCall(cwd, name, args, { extensionId: options.extensionId, extensionKind, sessionId: context?.sessionId ?? callOptions?.sessionId, taskId: callOptions?.taskId ?? context?.taskId }, { signal: callOptions?.signal ?? context?.signal, onprogress: callOptions?.onprogress });
    },
      panel: async (action, viewerId, payload, callOptions) => {
        const { browserPanel } = await import("../builtin-apps/browser/panel.ts");
        return browserPanel(cwd, { extensionId: options.extensionId, extensionKind, connectionId: currentSecurityContext()?.appConnectionId }, action, viewerId, payload, callOptions?.signal ?? currentSecurityContext()?.signal);
      },
      openDisplay: async ticket => {
        const { openBrowserDisplay } = await import("../builtin-apps/browser/panel.ts");
        return openBrowserDisplay(cwd, { extensionId: options.extensionId, extensionKind, connectionId: currentSecurityContext()?.appConnectionId }, ticket, currentSecurityContext()?.signal);
      },
      readDisplay: async id => {
        const { readBrowserDisplay } = await import("../builtin-apps/browser/panel.ts");
        return readBrowserDisplay(cwd, { extensionId: options.extensionId, extensionKind, connectionId: currentSecurityContext()?.appConnectionId }, id, currentSecurityContext()?.signal);
      },
      writeDisplay: async (id, data) => {
        const { writeBrowserDisplay } = await import("../builtin-apps/browser/panel.ts");
        await writeBrowserDisplay(cwd, { extensionId: options.extensionId, extensionKind, connectionId: currentSecurityContext()?.appConnectionId }, id, data, currentSecurityContext()?.signal);
      },
      closeDisplay: async id => {
        const { closeBrowserDisplay } = await import("../builtin-apps/browser/panel.ts");
        closeBrowserDisplay(cwd, { extensionId: options.extensionId, extensionKind, connectionId: currentSecurityContext()?.appConnectionId }, id);
      }
    },
    channel: {
      dataDir: (projectDir, id, channelId) => {
        if (id !== options.extensionId || pathKey(projectDir) !== pathKey(cwd)) throw new Error("Channel data identity mismatch");
        return channelDataDir(projectDir, id, channelId, extensionKind);
      },
      readNotificationTarget: readChannelNotificationTarget,
      writeNotificationTarget: writeChannelNotificationTarget,
      claimMessage: claimMessageForProcessing,
      messageKey: channelMessageKey,
      appendRun: appendChannelRun,
      registerNotifyHandler: value => registerChannelNotifyHandler({ ...value, cwd, pluginId: options.extensionId, extensionKind }),
      unregisterNotifyHandler: value => unregisterChannelNotifyHandler({ ...value, cwd, pluginId: options.extensionId, extensionKind }),
      sendNotification: async value => {
        await authorizeExtensionExecution({ projectDir: cwd, source: extensionKind, capability: "network-access", operation: "channel.sendNotification", resourceKind: "generic", resource: options.extensionId });
        return sendChannelNotification({ ...value, cwd });
      },
      runTextReply: async value => {
        await authorizeExtensionExecution({ projectDir: cwd, source: extensionKind, capability: "agent-invoke", operation: "channel.runTextReply", resourceKind: "generic", resource: options.extensionId });
        return runChannelTextReply({ ...value, cwd });
      },
      runReply: async value => {
        await authorizeExtensionExecution({ projectDir: cwd, source: extensionKind, capability: "agent-invoke", operation: "channel.runReply", resourceKind: "generic", resource: options.extensionId });
        return runChannelReply({ ...value, cwd });
      },
      runCompact: async value => {
        await authorizeExtensionExecution({ projectDir: cwd, source: extensionKind, capability: "agent-invoke", operation: "channel.runCompact", resourceKind: "generic", resource: options.extensionId });
        return runChannelCompact({ ...value, cwd });
      },
      resetSession: async value => {
        await authorizeExtensionExecution({ projectDir: cwd, source: extensionKind, capability: "agent-invoke", operation: "channel.resetSession", resourceKind: "generic", resource: options.extensionId });
        return resetChannelSession({ ...value, cwd });
      },
      shutdownReplyWorkers: shutdownChannelReplyWorkers,
      getTurnContext: getChannelTurnContext,
      parseSlashCommand: parseChannelSlashCommand
    },
    extensions: {
      async notifyDataChanged(change) { notifyExtensionDataChanged({ projectDir: cwd, extensionId: options.extensionId, extensionKind, sharedFiles: change?.sharedFiles === true }); },
      discoverResources: ({ cwd: resourceCwd, agentDir: resourceAgentDir, kind, includeDisabled }) => discoverExtensionResources({ cwd: resourceCwd, agentDir: resourceAgentDir, kind, includeDisabled }),
      readManifest: (extensionPath, kind = extensionKind) => {
        const item = [...indexedExtensionResources(cwd, agentDir, kind).values()].find(resource => pathKey(resource.path) === pathKey(extensionPath));
        if (!item) throw new Error("Extension manifest not found");
        return item.manifest;
      },
      readConfigState: (projectDir, extensionId, _manifest, kind = extensionKind) => {
        const target = findExtensionResource({ cwd: projectDir, agentDir, kind, includeDisabled: true, id: extensionId });
        if (!target || target.error) throw new Error("Extension configuration unavailable");
        return extensionConfigState(projectDir, agentDir, target);
      }
    },
    path: {
      key: pathKey,
      isSameOrInsideDirectory
    }
  };
  return api;
}

installExtensionHostApi();
