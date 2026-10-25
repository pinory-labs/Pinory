import { permissionCategory, permissionOwnerFromChain, type PermissionCategory } from "./permission-categories.ts";

/** User-facing permissions. Execution capabilities remain in the security engine. */
export const permissionSettings = [
  { id: "files", label: "文件与文件夹", categories: ["files-read", "files-write"], description: "使用自己的数据，或访问 Agent 获准使用的文件。" },
  { id: "agent-use", label: "使用 Agent 与模型", categories: ["agent-use"], description: "让当前项目的 Agent 处理工作，或使用 Pinory 配置的模型，会产生模型用量。" },
  { id: "agent-cooperation", label: "Agent 合作", categories: ["agent-cooperation"], description: "邀请其他 Agent 处理任务并接收结果，会产生模型用量。" },
  { id: "network", label: "调用在线服务", categories: ["network"], description: "允许 Pinory 代应用请求在线接口，例如发送外部消息。应用自身的联网由运行环境控制。" },
  { id: "browser", label: "操作浏览器", categories: ["browser"], description: "打开网页、读取网页内容并操作浏览器。" },
  { id: "credentials", label: "使用密码与密钥", categories: ["credentials"], description: "使用凭据服务保存的密码和密钥。仍需先解锁保险库。" },
  { id: "execution", label: "运行程序与脚本", categories: ["execution"], description: "让 Pinory 执行命令、脚本或外部程序。" },
  { id: "external-tools", label: "调用外部工具", categories: ["external-tools"], description: "连接和调用 MCP 工具服务，例如浏览器自动化工具。" }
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
