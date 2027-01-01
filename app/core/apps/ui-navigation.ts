import { AsyncLocalStorage } from "node:async_hooks";
import { currentProjectAgent } from "../agent-context.ts";
import { currentRequestIdentity } from "../request-identity.ts";
import { currentSecurityContext } from "../security/context.ts";
import { inProjectAgent, readProjectAgentPreferences } from "../project-agents.ts";
import { discoverApps, resolveApp } from "./registry.ts";
import { appSegment } from "./manifest.ts";
import { getAppConnectionById } from "./service.ts";
import { AppUiNavigationBroker, type AppUiScope } from "./ui-navigation-broker.ts";
import type { AppOpenTarget } from "../../../resources/extension-runtime/platform-contract.ts";
import { isAppUiDiscardIntentId, type AppUiCloseMode, type AppUiNavigationReply } from "../../shared/app-ui-navigation.ts";

const origins = new AsyncLocalStorage<{ scope: AppUiScope; discardIntentId?: string } | undefined>();
export const appUiNavigation = new AppUiNavigationBroker();
export function appUiScope(sessionId: string, clientId: unknown): AppUiScope | undefined {
  const identity = currentRequestIdentity(), agent = currentProjectAgent();
  if (!identity?.ownerSessionId || !agent || typeof clientId !== "string" || !/^[\w-]{16,80}$/.test(clientId) || !sessionId) return;
  return { instanceId: identity.instanceId, userId: identity.userId, ownerSessionId: identity.ownerSessionId,
    projectId: agent.projectId, agentId: agent.agentId, sessionId, clientId };
}
/** Established by the authenticated chat transport, never from model/tool arguments. */
export function withAppUiOrigin<T>(scope: AppUiScope | undefined, run: () => T, discardIntentId?: unknown): T {
  return origins.run(scope && { scope, discardIntentId: isAppUiDiscardIntentId(discardIntentId) ? discardIntentId : undefined }, run);
}
function allowedPackage(projectDir: string, packageId: string): boolean {
  const selection = readProjectAgentPreferences(projectDir)?.extensions;
  return !selection || selection.mode === "inherit" || selection.extensionIds.includes(`app:${packageId}`);
}
export function appUiCatalog(projectDir: string) {
  const selection = readProjectAgentPreferences(projectDir)?.extensions;
  const selected = selection?.mode === "select" ? new Set(selection.extensionIds) : undefined;
  return discoverApps(projectDir).filter(app => app.enabled && app.available && (!selected || selected.has(`app:${app.packageId}`)))
    .map(app => ({ packageId: app.packageId, viewId: app.id, label: app.label, description: app.description }));
}
function authorizedOrigin(projectDir: string, packageId: string): AppUiScope {
  const origin = origins.getStore()?.scope, agent = currentProjectAgent(projectDir), security = currentSecurityContext();
  const identity = currentRequestIdentity();
  if (!origin || !agent || security?.background || origin.projectId !== agent.projectId || origin.agentId !== agent.agentId
    || identity?.ownerSessionId !== origin.ownerSessionId || identity?.userId !== origin.userId || identity?.instanceId !== origin.instanceId
    || security?.sessionId !== origin.sessionId) throw new Error("本次调用没有前台界面来源；可继续调用后台工具，不能查看或操作 App 界面");
  if (!allowedPackage(projectDir, packageId)) throw new Error("当前 Agent 未启用此 App 扩展");
  return origin;
}
export async function openAgentAppUi(projectDir: string, packageId: string, viewId: string, data?: Record<string, unknown>, signal?: AbortSignal) {
  const origin = authorizedOrigin(projectDir, packageId);
  if (!packageId || !viewId || data !== undefined && (!data || typeof data !== "object" || Array.isArray(data)
    || Buffer.byteLength(JSON.stringify(data)) > 8192)) throw new Error("App 打开参数不正确或超过 8 KiB");
  const app = resolveApp(projectDir, `${packageId}:${viewId}`).definition;
  const target: AppOpenTarget = { projectId: origin.projectId, packageId: app.packageId, viewId: app.id, ...(data ? { data } : {}) };
  await appUiNavigation.waitForClient(origin, signal);
  return appUiNavigation.open(origin, target, signal);
}
export async function closeAgentAppUi(projectDir: string, packageId: string, viewId: string, signal?: AbortSignal, mode?: AppUiCloseMode) {
  const origin = authorizedOrigin(projectDir, packageId);
  appSegment(packageId); appSegment(viewId);
  // Do not resolve/start the App: an unavailable or already closed view can still be closed.
  await appUiNavigation.waitForClient(origin, signal);
  return appUiNavigation.close(origin, { projectId: origin.projectId, packageId, viewId }, signal, undefined,
    { mode, discardIntentId: mode === "discard" ? origins.getStore()?.discardIntentId : undefined });
}
export async function requestAgentAppView(projectDir: string, packageId: string, viewId: string, action: "status" | "reload", signal?: AbortSignal) {
  const origin = authorizedOrigin(projectDir, packageId);
  appSegment(packageId); appSegment(viewId);
  const target = { projectId: origin.projectId, packageId, viewId };
  await appUiNavigation.waitForClient(origin, signal);
  return appUiNavigation[action](origin, target, signal);
}
/** Only a live matching navigation request can exempt its waiting Agent turn. */
export function claimAgentAppReload(connection: ReturnType<typeof getAppConnectionById>, value: unknown): string | undefined {
  if (!value || typeof value !== "object") return;
  const { requestId, sessionId, agentId, clientId } = value as Record<string, unknown>;
  if (typeof requestId !== "string" || typeof sessionId !== "string" || typeof agentId !== "string") return;
  if (!allowedPackage(connection.projectDir, connection.packageId)) return;
  const scope = inProjectAgent(connection.projectDir, agentId, () => appUiScope(sessionId, clientId));
  if (scope && scope.ownerSessionId === connection.ownerSessionId && appUiNavigation.claimReload(scope, requestId, {
    projectId: connection.projectId, packageId: connection.packageId, viewId: connection.view.definition.id,
  })) return scope.sessionId;
}
export function acknowledgeAppUi(scope: AppUiScope, reply: AppUiNavigationReply): boolean {
  return appUiNavigation.acknowledge(scope, reply, (instanceId, target) => {
    const connection = getAppConnectionById(instanceId);
    if (connection.ownerSessionId !== scope.ownerSessionId || connection.projectId !== scope.projectId
      || connection.packageId !== target.packageId || connection.view.definition.id !== target.viewId)
      throw new Error("App 界面回执与请求不匹配");
  });
}
