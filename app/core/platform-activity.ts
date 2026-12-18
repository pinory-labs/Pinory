import { createHash } from "node:crypto";
import { projectPlatformActivityFile, projectPlatformRemindersFile } from "./paths.ts";
import { readJsonFile, writeJsonAtomic } from "./json-file.ts";
import type { ActivityInput, ActivityItem, PlatformOwner } from "../../resources/extension-runtime/platform-contract.ts";
type Store = { items: ActivityItem[] };
const load = (projectDir: string) => (readJsonFile(projectPlatformActivityFile(projectDir)) as Store | undefined)?.items ?? [];
const save = (projectDir: string, items: ActivityItem[]) => writeJsonAtomic(projectPlatformActivityFile(projectDir), { items });
const ownerKey = (owner: PlatformOwner) => JSON.stringify([owner.projectId, owner.kind, owner.packageId]);
const same = (item: ActivityItem, owner: PlatformOwner) => ownerKey(item) === ownerKey(owner);
const cancellers = new Map<string, () => void | Promise<void>>();

export class PlatformActivityError extends Error {
  readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = "PlatformActivityError";
    this.statusCode = statusCode;
  }
}

export function listPlatformActivity(projects: readonly { id: string; path: string }[]) {
  return projects.flatMap(project => load(project.path)).filter(item => projects.some(project => project.id === item.projectId))
    .map(item => ({...item, cancellable: item.status === "running" && cancellers.has(item.key)}));
}
export function updatePlatformActivity(projectDir: string, owner: PlatformOwner, input: ActivityInput, cancel?: () => void | Promise<void>): ActivityItem {
  if (!input || !/^[\w.:-]{1,160}$/.test(input.id) || typeof input.title !== "string" || !input.title.trim() || input.title.length > 160
    || !["running", "completed", "failed", "cancelled"].includes(input.status) || (input.detail !== undefined && (typeof input.detail !== "string" || input.detail.length > 1000))
    || input.progress !== undefined && (!Number.isFinite(input.progress) || input.progress < 0 || input.progress > 1)) throw new PlatformActivityError(400, "工作状态不正确");
  if (input.agentWorkId !== undefined && (typeof input.agentWorkId !== "string" || !/^[\w-]{1,160}$/.test(input.agentWorkId))) throw new PlatformActivityError(400, "工作标识不正确");
  if (input.target !== undefined && (!input.target || typeof input.target !== "object" || Array.isArray(input.target) || JSON.stringify(input.target).length > 8192
    || Object.keys(input.target).some(key => !["viewId", "sessionId", "agentId", "data"].includes(key))
    || input.target.viewId !== undefined && typeof input.target.viewId !== "string" || input.target.sessionId !== undefined && typeof input.target.sessionId !== "string"
    || input.target.agentId !== undefined && typeof input.target.agentId !== "string"
    || input.target.data !== undefined && (!input.target.data || typeof input.target.data !== "object" || Array.isArray(input.target.data)))) throw new PlatformActivityError(400, "打开目标不正确");
  const id = input.agentWorkId ? `agent:${input.agentWorkId}` : input.id;
  const key = createHash("sha256").update(ownerKey(owner) + id).digest("hex");
  const items = load(projectDir), previous = items.find(item => item.key === key);
  const muted = (readJsonFile(projectPlatformRemindersFile(projectDir)) as Record<string, boolean> | undefined)?.[ownerKey(owner)] === false;
  const completedWorkUnread = input.status !== "running" && (!previous || previous.status === "running");
  const unread = input.status === "running" ? previous?.unread ?? false : input.unread ?? (completedWorkUnread ? true : previous?.unread ?? false);
  const item: ActivityItem = { id, title: input.title.trim(), detail: input.detail, status: input.status, progress: input.progress, target: input.target,
    agentWorkId: input.agentWorkId, ...owner, key, updatedAt: Date.now(), unread: muted ? false : unread,
    cancellable: input.status === "running" && Boolean(cancel ?? cancellers.get(key)) };
  const next = items.filter(row => row.key !== key);
  next.push(item);
  // Preserve active and unread work; reject overflow rather than lose unseen results.
  const removable = next.filter(row => row.status !== "running" && !row.unread).sort((a,b) => a.updatedAt - b.updatedAt);
  while (next.length > 1000 && removable.length) next.splice(next.indexOf(removable.shift()!), 1);
  if (next.length > 1000) throw new PlatformActivityError(409, "工作记录已满，请先处理未读结果");
  save(projectDir, next);
  if (item.cancellable && cancel) cancellers.set(key, cancel); else if (!item.cancellable) cancellers.delete(key);
  return item;
}
export function markPlatformActivityRead(projectDir: string, key: string, owner?: PlatformOwner) {
  const items = load(projectDir), item = items.find(row => row.key === key && (!owner || same(row, owner)));
  if (!item) throw new PlatformActivityError(404, "找不到这条提醒");
  item.unread = false; save(projectDir, items); return item;
}
export async function cancelPlatformActivity(projectDir: string, key: string, owner?: PlatformOwner) {
  const item = load(projectDir).find(row => row.key === key && (!owner || same(row, owner))), cancel = cancellers.get(key);
  if (!item || !cancel || item.status !== "running") throw new PlatformActivityError(409, "此工作当前不能停止");
  await cancel();
}
export function setPlatformReminders(projectDir: string, owner: PlatformOwner, enabled: boolean) {
  const file = projectPlatformRemindersFile(projectDir);
  const settings = (readJsonFile(file) as Record<string, boolean> | undefined) ?? {};
  settings[ownerKey(owner)] = enabled; writeJsonAtomic(file, settings);
}
export function platformRemindersEnabled(projectDir: string, owner: PlatformOwner) { return (readJsonFile(projectPlatformRemindersFile(projectDir)) as Record<string, boolean> | undefined)?.[ownerKey(owner)] !== false; }
export function releasePlatformActivity(projectDir: string, owner: PlatformOwner) { for (const item of load(projectDir)) if (same(item, owner)) cancellers.delete(item.key); }
