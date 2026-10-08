export type ApprovalMode = "smart" | "manual" | "off" | "trusted";

/** Only executing owners participate; transport identities and operation targets do not. */
export function permissionOwnerFromChain(chain: ReadonlyArray<{ kind: string; id: string; label?: string }>) {
  const owner = [...chain].reverse().find(ref => ["app", "plugin", "skill", "channel-worker"].includes(ref.kind))
    ?? chain.find(ref => ref.kind === "user");
  return owner ? { kind: owner.kind, id: owner.id, label: owner.label ?? owner.id }
    : { kind: "runtime", id: "pinory-runtime", label: "Pinory / Agent" };
}

// Capability names describe execution; categories describe what a user authorizes.
export const permissionCategories = {
  "fs.read": "files-read", "fs.write": "files-write",
  "process.exec": "execution", "process.shell": "execution", "process.spawn": "execution", "process.signal": "execution", "codemode.run": "execution",
  "net.connect": "network", "net.listen": "network-listen",
  "secret.use": "credentials", "browser.control": "browser",
  "mcp.connect": "external-tools", "mcp.invoke": "external-tools",
  "plugin.load": "extensions", "app.load": "extensions", "extension.install": "extensions-install",
  "task.schedule": "tasks", "task.run": "tasks",
  "system.modify": "system", "device.access": "devices"
} as const;
export type PermissionCategory = typeof permissionCategories[keyof typeof permissionCategories];
export function permissionCategory(capability: string): PermissionCategory | undefined {
  return permissionCategories[capability as keyof typeof permissionCategories];
}
export function permissionCategoryLabel(category: string): string {
  const labels: Record<PermissionCategory, string> = {
    "files-read": "读取文件", "files-write": "修改文件", execution: "运行命令与代码",
    network: "访问网络", "network-listen": "提供网络服务", credentials: "使用凭据", browser: "使用浏览器",
    "external-tools": "使用外部工具", extensions: "运行应用与插件", "extensions-install": "安装与更新扩展",
    tasks: "安排与执行任务", system: "修改系统", devices: "访问设备"
  };
  return labels[category as PermissionCategory] ?? category;
}
