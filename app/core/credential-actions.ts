import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { agentExtensionResources } from "./agent-extension-selection.ts";
import { currentProjectAgent } from "./agent-context.ts";
import { agentDir } from "./paths.ts";
import { readProjectAgentPreferences } from "./project-agents.ts";
import { currentRequestIdentity } from "./request-identity.ts";
import { currentSecurityContext } from "./security/context.ts";
import { secretBroker, type CredentialActionSource } from "./secret-broker.ts";
import { readSecretRef } from "./secret-ref.ts";
import { isBundledInstallation } from "./builtin-trust.ts";
import type { CredentialBrowserCall } from "./bots/package-browser.ts";

export type BotCredentialAccess = { tools: ExtensionFactory; browserWorkflow?: CredentialBrowserCall };

export function assertCredentialProvider(source: CredentialActionSource, provider: string, bundledOnly = false) {
  const preferences = readProjectAgentPreferences(source.projectPath, source.agentId);
  if (!preferences || !agentExtensionResources(source.projectPath, agentDir, preferences.extensions).selected
    .some(extension => extension.scope === "system" && extension.enabled && !extension.error &&
      extension.manifest.secretProvider?.provider === provider &&
      (!bundledOnly || isBundledInstallation(extension.kind, extension.manifest.id, extension.path))))
    throw new Error("来源 Agent 没有启用这条凭据的保险库扩展");
}

export function credentialActionTools(
  source: CredentialActionSource, assertSource: () => void,
  options: { prepare?: boolean; provider?: string; verifyCaller?: (signal: AbortSignal) => Promise<void> } = {},
): ExtensionFactory {
  const assertAllowed = (provider: string) => {
    assertSource();
    if (options.provider !== undefined && provider !== options.provider)
      throw new Error("此凭据不属于已授权的保险库");
    assertCredentialProvider(source, provider, options.provider !== undefined);
  };
  return pi => {
    let botQueries = 0;
    if (options.prepare) pi.registerTool({
      name: "prepare_credential_action", label: "准备凭据操作",
      description: "请作者批准一项固定的 HTTPS 查询。使用保险库中的 API Token。只能提交凭据引用；不要把 Token 放进地址或参数。Bot 不得新建授权。",
      parameters: Type.Object({
        name: Type.String({ pattern: "^[a-z][a-z0-9_-]{0,63}$" }),
        url: Type.String({ maxLength: 2048 }),
        secretRef: Type.Object({ source: Type.Literal("provider"), provider: Type.String(), id: Type.String() }, { additionalProperties: false }),
        publicResult: Type.Optional(Type.Object({
          field: Type.String({ maxLength: 64 }),
          values: Type.Array(Type.String({ maxLength: 64 }), { minItems: 1, maxItems: 16 }),
        }, { additionalProperties: false })),
      }, { additionalProperties: false }),
      async execute(_id, { secretRef, ...definition }, signal, _update, context) {
        if (currentSecurityContext()?.background || !currentRequestIdentity())
          throw new Error("请在来源 Agent 的交互会话中准备凭据授权");
        const ref = readSecretRef(secretRef);
        if (!ref) throw new Error("该凭据引用无效");
        assertAllowed(ref.provider);
        const run = await secretBroker().prepareCredentialAction({ ...source, sessionId: context.sessionManager.getSessionId() },
          definition, ref, signal ?? new AbortController().signal);
        return { content: [{ type: "text", text: `已批准「${run.name}」。使用 run_credential_action 执行。` }], details: undefined };
      },
    });
    pi.registerTool({
      name: "run_credential_action", label: "执行已批准的凭据操作",
      description: "执行来源 Agent 已获批的固定查询。name 留空可查看获批的操作名称。此工具无法查看凭据或改变查询。",
      parameters: Type.Object({ name: Type.Optional(Type.String({ pattern: "^[a-z][a-z0-9_-]{0,63}$" })) }, { additionalProperties: false }),
      executionMode: "sequential",
      async execute(_id, { name }, child) {
        const signal = child ?? new AbortController().signal;
        assertSource();
        await options.verifyCaller?.(signal);
        signal.throwIfAborted();
        const broker = secretBroker();
        if (name && !options.prepare && ++botQueries > 8) throw new Error("本轮 Bot 的凭据查询已达到上限");
        let value: Awaited<ReturnType<typeof broker.runCredentialAction>> | { actions: string[] };
        if (name) {
          value = await broker.runCredentialAction(source, name, assertAllowed, signal);
        } else {
          if (options.provider !== undefined) assertAllowed(options.provider); else assertSource();
          value = { actions: broker.credentialActionNames(source, options.provider) };
        }
        return { content: [{ type: "text", text: JSON.stringify(value) }], details: undefined };
      },
    });
  };
}

export function agentCredentialActionTools(projectPath: string): ExtensionFactory {
  const agent = currentProjectAgent(projectPath);
  if (!agent?.projectId) return () => {};
  return credentialActionTools({ ...agent, projectPath }, () => {
    const current = currentProjectAgent(projectPath);
    if (current?.agentId !== agent.agentId || current.projectId !== agent.projectId)
      throw new Error("来源 Agent 已变更");
  }, { prepare: true });
}
