import { join } from "node:path";
import type { PinoryHostApi } from "../../extension-runtime/pinory-host.ts";
import type { ExtensionDataDirectories } from "../../extension-runtime/extension-data.ts";

export type MemoryData = ExtensionDataDirectories & { agentId?: string };
export function forAgent(data: ExtensionDataDirectories, agentId: string): MemoryData {
  if (!/^[\w-]{1,100}$/.test(agentId)) throw new Error("Agent 记忆身份无效");
  return {...data,agentId};
}
export const agentRoot = (data: MemoryData) => {
  if (!data.project || !data.agentId) throw new Error("请选择所属 Agent");
  return join(data.project,"agents",data.agentId);
};
export async function memoryContext(host: PinoryHostApi, agentId?: string) {
  const identity = await host.runtime.context(), selected = agentId ?? identity.agentId;
  if (!selected || agentId && agentId!==identity.agentId && !(await host.agent.list()).some(agent=>agent.id===selected)) throw new Error("请选择有效的 Agent");
  const project = host.data.project;
  // The same logical scopes can be used inside the conversation's own data tree.
  const data = forAgent(identity.scope === "conversation" && project
    ? { ...host.data, global: join(project, "global") } : host.data, selected);
  return {agentId:selected,data,scope:identity.scope};
}
