import type { SessionManager } from "@earendil-works/pi-coding-agent";

export function sessionEditingState(manager: SessionManager) {
  const labels = Object.fromEntries(manager.getEntries().flatMap(entry => {
    const label = manager.getLabel(entry.id);
    return label ? [[entry.id, label]] : [];
  }));
  return { labels };
}

export function setMessageBookmark(manager: SessionManager, entryId: string, label: string): void {
  if (!manager.getEntry(entryId)) throw new Error("消息不存在");
  if (typeof label !== "string" || label.length > 120) throw new Error("书签名称最多 120 字");
  manager.appendLabelChange(entryId, label.trim() || undefined);
}
