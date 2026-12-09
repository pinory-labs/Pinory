import { z } from "zod";
import { maxBotOutputBytes, maxBotOutputFiles, botFileSegments } from "./task-files.ts";
import { maxBotWorkBytes, maxBotWorkEntries } from "../../shared/bots.ts";
export { maxBotWorkBytes, maxBotWorkEntries };

export { botWorkRoot, botRuntimeDataRoot, botOutputRoot, botRetainedTrees, botRetainedTreeNames } from "./storage-paths.ts";
export const botFileChunkSize = 512 * 1024;
export const botFileHash = z.string().regex(/^[a-f0-9]{64}$/);

export function botWorkSegments(name: string) {
  const parts = name.split("/");
  if (Buffer.byteLength(name) > 1024 || parts.length > 20 || parts.some(part =>
    !part || part === "." || part === ".." || /[\\:*?"<>|\p{Cc}\p{Cs}]|[. ]$/u.test(part) ||
    Buffer.byteLength(part) > 240 || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(part)))
    throw new Error("Bot 工程文件路径无效");
  return parts;
}

const file = z.strictObject({ name: z.string(), sha: botFileHash,
  size: z.number().int().min(0).max(maxBotWorkBytes), executable: z.boolean() });
const directory = z.strictObject({ name: z.string(), sha: z.null(), size: z.literal(0), executable: z.literal(false) });
export type BotWorkEntry = z.infer<typeof file> | z.infer<typeof directory>;
export type BotWorkFile = z.infer<typeof file>;
export type BotRetainedTree = "work" | "runtime";
export type BotFileTree = BotRetainedTree | "output";
export type BotWorkCheckout = {
  entries: readonly BotWorkEntry[];
  storage?: { root: string; key?: string };
  read: (name: string) => Uint8Array;
};
export type BotWorkDelta = {
  entries: readonly BotWorkEntry[];
  changed: ReadonlyMap<string, Uint8Array>;
};

/** Exclude rebuildable state; keep application code, assets and package manifests. */
const ignoredDirectory = /^(?:node_modules|__pycache__|\.git|\.cache|\.venv|\.godot|\.next|\.vite|\.pnpm-store)$/i;
export const discardWorkDirectory = (name: string) => ignoredDirectory.test(name);

export function validateBotTree(tree: BotFileTree, value: unknown): BotWorkEntry[] {
  const working = tree !== "output";
  const entries = z.array(z.union([file, directory])).max(working ? maxBotWorkEntries : maxBotOutputFiles).parse(value);
  let bytes = 0;
  const names = new Map<string, BotWorkEntry>();
  const normalize = (name: string) => name.normalize("NFC").toLowerCase();
  for (const entry of entries) {
    const parts = working ? botWorkSegments(entry.name) : botFileSegments(entry.name);
    if (!working && entry.sha === null) throw new Error("Bot 交付清单有无效目录");
    if (tree === "work" && (entry.sha === null ? parts : parts.slice(0, -1)).some(discardWorkDirectory))
      throw new Error("Bot 工程清单包含不应保存的目录");
    const key = normalize(entry.name);
    if (names.has(key)) throw new Error("Bot 文件路径重复");
    names.set(key, entry);
    bytes += entry.size;
    if (bytes > (working ? maxBotWorkBytes : maxBotOutputBytes)) throw new Error("Bot 文件空间已满");
  }
  if (working) for (const entry of entries) {
    const parentName = entry.name.split("/").slice(0, -1).join("/");
    if (parentName) {
      const parent = names.get(normalize(parentName));
      if (parent?.sha !== null || parent.name !== parentName) throw new Error("Bot 工程清单缺少有效的上级目录");
    }
  }
  return entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

export const sameWorkEntry = (left: BotWorkEntry | undefined, right: BotWorkEntry) =>
  Boolean(left && left.sha === right.sha && left.size === right.size && left.executable === right.executable);
