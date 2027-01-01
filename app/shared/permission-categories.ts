export type ApprovalMode = "smart" | "manual" | "off" | "trusted";

/** Only executing owners participate; transport identities and operation targets do not. */
export function permissionOwnerFromChain(chain: ReadonlyArray<{ kind: string; id: string; label?: string }>) {
  const owner = [...chain].reverse().find(ref => ["app", "plugin", "channel-worker"].includes(ref.kind))
    ?? chain.find(ref => ref.kind === "user");
  return owner ? { kind: owner.kind, id: owner.id, label: owner.label ?? owner.id }
    : { kind: "runtime", id: "pinory-runtime", label: "Pinory / Agent" };
}

/** Skills annotate provenance; they never replace the caller's authorization identity. */
export function permissionSourcesFromChain(chain: ReadonlyArray<{ kind: string; id: string }>) {
  const sources = chain.filter(ref => ["app", "plugin", "channel-worker"].includes(ref.kind)
    || ref.kind === "runtime" && ref.id === "pinory-runtime");
  return sources.length ? sources : [permissionOwnerFromChain(chain)];
}

// Capability names describe execution; categories describe what a user authorizes.
// "browser" is retained for persisted grants and SDK compatibility. Its public
// setting is the same App/tool permission used by MCP, not a separate feature.
export const permissionCategories = {
  "fs.read": "files-read", "fs.write": "files-write", "fs.share": "file-sharing", "project.config": "project-config",
  "process.exec": "execution", "process.shell": "execution", "process.spawn": "execution", "process.signal": "execution", "codemode.run": "execution",
  "net.connect": "network", "net.listen": "network-listen",
  "secret.use": "credentials", "browser.control": "browser", "agent.collaborate": "agent-cooperation",
  "mcp.connect": "external-tools", "mcp.invoke": "external-tools",
  "plugin.load": "extensions", "app.load": "extensions",
  "agent.invoke": "agent-use",
  "resource.uninstall": "resource-uninstall",
  "system.modify": "system"
} as const;
export type PermissionCategory = typeof permissionCategories[keyof typeof permissionCategories];
export function permissionCategory(capability: string): PermissionCategory | undefined {
  return permissionCategories[capability as keyof typeof permissionCategories];
}
export function permissionCategoryLabel(category: string): string {
  const labels: Record<PermissionCategory, string> = {
    "files-read": "读取文件", "files-write": "修改文件", "file-sharing": "管理文件共享", "project-config": "修改项目配置", execution: "运行命令与代码",
    network: "调用在线服务", "network-listen": "提供网络服务", credentials: "使用受保护的凭据", browser: "调用应用与工具", "agent-cooperation": "Agent 合作",
    "external-tools": "调用应用与工具", extensions: "运行应用与插件",
    "agent-use": "使用 Agent 与模型", "resource-uninstall": "卸载扩展", system: "修改系统"
  };
  return labels[category as PermissionCategory] ?? category;
}

export type SourcePermissionChoice = "default" | "allow" | "ask" | "deny";
export type PermissionSource = { kind: "agent" | "app" | "plugin"; id: string };
export function permissionSourceOwner(source: PermissionSource) {
  return source.kind === "agent" ? {kind:"runtime" as const,id:"pinory-runtime"} : source;
}
export function permissionSourceKey(source: {kind:string;id:string}) { return `${source.kind}:${source.id}`; }
export const permissionDescriptions: Record<PermissionCategory,string> = {
  "files-read":"在文件范围内读取业务资料；扩展自有数据仍可正常使用。",
  "files-write":"在文件范围内修改业务文件；不扩大目录范围。",
  "file-sharing":"创建和管理本项目的文件共享与接收邀请；不能列出未授权项目或修改其他项目的共享。",
  "project-config":"允许读取和修改本项目的 .pi 配置、扩展和数据。扩展自有数据无需开启此权限。",
  execution:"通过宿主运行命令、代码和外部程序。",
  network:"允许 Pinory 代此来源请求在线接口；严格隔离中的命令也只有获准后才接入配置网络。本机进程直接联网不受此开关拦截。",
  "network-listen":"通过宿主启动对外提供服务的网络端口。",
  credentials:"通过宿主使用已接入凭据服务中的秘密；不管理账号、不自动解锁保险库。",
  browser:"调用应用提供的工具；账号与凭据使用单独判断。",
  "agent-cooperation":"邀请本项目的其他 Agent 处理任务，通过文件位置引用共用资料并接收结果，会产生模型用量。参与者和用途由任务或计划确定。",
  "external-tools":"通过宿主连接和调用 MCP 等外部工具。",
  extensions:"通过宿主运行其他应用与插件。",
  "agent-use":"让当前项目的 Agent 处理工作，或使用 Pinory 配置的模型，会产生模型用量。",
  "resource-uninstall":"卸载应用、插件或 Skill；授权区分安装范围与是否删除数据。",
  system:"修改系统设置；安装级禁止和隔离限制仍然有效。",
};
