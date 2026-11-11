import type { SessionTreeEntry, SessionTreeNode } from "./types";
import { type BranchTreeRow } from './workspace-types';
import { isRecord } from './workspace-message-format';

export function buildActivePath(nodes: SessionTreeNode[], targetId: string | null): Set<string> {
  if (!targetId) return new Set();

  const parentById = new Map<string, string | null>();
  const pending = nodes.map((node) => ({ node, parentId: null as string | null }));
  while (pending.length > 0) {
    const current = pending.pop();
    if (!current) break;
    const id = current.node.entry.id;
    parentById.set(id, current.parentId);
    if (id === targetId) {
      const path = new Set<string>();
      let pathId: string | null | undefined = id;
      while (pathId) {
        path.add(pathId);
        pathId = parentById.get(pathId);
      }
      return path;
    }
    for (const child of current.node.children) {
      pending.push({ node: child, parentId: id });
    }
  }
  return new Set();
}

export function compressSessionTreeNode(node: SessionTreeNode): { node: SessionTreeNode; skipped: number } {
  let current = node;
  let skipped = current.skipped ?? 0;
  while (current.children.length === 1) {
    current = current.children[0];
    skipped += 1 + (current.skipped ?? 0);
  }
  return { node: current, skipped };
}

export function flattenBranchRows(nodes: SessionTreeNode[], activePathIds: Set<string>): BranchTreeRow[] {
  const rows: BranchTreeRow[] = [];
  const pending = nodes.map((node, index) => ({
    node,
    isLast: index === nodes.length - 1,
    parentLines: [] as boolean[]
  })).reverse();
  while (pending.length > 0) {
    const current = pending.pop();
    if (!current) break;
    const compressed = compressSessionTreeNode(current.node);
    const representative = compressed.node;
    rows.push({
      id: representative.entry.id,
      label: sessionTreeEntryLabel(representative.entry),
      role: sessionTreeEntryRole(representative.entry),
      skipped: compressed.skipped,
      isLast: current.isLast,
      parentLines: current.parentLines,
      isActive: activePathIds.has(representative.entry.id),
      isOnPath: activePathIds.has(current.node.entry.id) || activePathIds.has(representative.entry.id)
    });
    for (let index = representative.children.length - 1; index >= 0; index -= 1) {
      pending.push({
        node: representative.children[index],
        isLast: index === representative.children.length - 1,
        parentLines: [...current.parentLines, !current.isLast]
      });
    }
  }
  return rows;
}

export function sessionTreeEntryRole(entry: SessionTreeEntry): string | null {
  const role = entry.message?.role;
  return role === "user" || role === "assistant" ? role : null;
}

export function sessionTreeEntryLabel(entry: SessionTreeEntry): string {
  if (entry.summary) return trimBranchLabel(entry.summary);
  if (entry.type === "message" && entry.message) {
    const text = sessionTreeMessageContentText(entry.message.content);
    if (text) return trimBranchLabel(text);
    if (entry.message.role === "assistant") return "[assistant]";
    if (entry.message.role === "user") return "[user]";
  }
  return entry.customType || entry.type;
}

export function sessionTreeMessageContentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((item) => {
      if (typeof item === "string") return item;
      if (!isRecord(item)) return "";
      if (typeof item.text === "string") return item.text;
      if (typeof item.content === "string") return item.content;
      return "";
    })
    .filter(Boolean)
    .join(" ");
}

export function trimBranchLabel(text: string): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  return normalized.length > 40 ? `${normalized.slice(0, 40)}...` : normalized;
}
