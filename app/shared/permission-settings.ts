import { permissionCategory, permissionOwnerFromChain, type PermissionCategory } from "./permission-categories.ts";

/** User-facing permissions. Execution capabilities remain in the security engine. */
export const permissionSettings = [
  { id: "project-config", label: "修改项目配置", categories: ["project-config"], description: "允许读取和修改本项目的 .pi 配置、扩展和数据。扩展默认关闭；自有数据无需开启。" },
  { id: "agent-use", label: "使用 Agent 与模型", categories: ["agent-use"], description: "让当前项目的 Agent 处理工作，或使用 Pinory 配置的模型，会产生模型用量。" },
  { id: "agent-cooperation", label: "Agent 合作", categories: ["agent-cooperation"], description: "邀请其他 Agent 处理任务并接收结果，会产生模型用量。" },
  { id: "network", label: "调用在线服务", categories: ["network"], description: "允许 Pinory 代应用请求在线接口，例如发送外部消息。应用自身的联网由运行环境控制。" },
  { id: "credentials", label: "使用密码与密钥", categories: ["credentials"], description: "允许申请使用凭据；具体账号、用途和目标仍需授权，已批准的绑定可复用。保险库仍需解锁。" },
  { id: "execution", label: "运行程序与脚本", categories: ["execution"], description: "让 Pinory 执行命令、脚本或外部程序。" },
  { id: "external-tools", label: "调用应用与工具", categories: ["external-tools", "browser"], description: "调用应用或 MCP 服务提供的工具。浏览器与其他应用使用同一项授权。" }
] as const satisfies readonly {id:string;label:string;categories:readonly PermissionCategory[];description:string}[];
export type PermissionSetting = typeof permissionSettings[number];
export function permissionSetting(category: string) {
  return permissionSettings.find(setting => (setting.categories as readonly string[]).includes(category));
}

/** The owner comes from the host's request chain, never an App-supplied settings target. */
export function extensionPermission(request: { capability: string; principal: { chain?: Array<{kind:string;id:string;label?:string}> } }): {source:{kind:'app'|'plugin';id:string};setting:PermissionSetting}|undefined {
  const owner=permissionOwnerFromChain(request.principal.chain??[]);
  const category=permissionCategory(request.capability),setting=category&&permissionSetting(category);
  if(!setting||(owner.kind!=='app'&&owner.kind!=='plugin'))return;
  return {source:{kind:owner.kind,id:owner.id},setting};
}
