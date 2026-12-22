import { lstatSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { extensionDataSegments } from "../../resources/extension-runtime/extension-data.ts";
import { themeWebPath, workspaceThemeId } from "../../resources/extension-runtime/workspace-theme.ts";
import { themeLocaleTag } from "../../resources/extension-runtime/workspace-theme-text.ts";
import type { StorageCategory, StoragePackageIdentity } from "../shared/project-storage-usage.ts";
import { promptFileNames } from "../shared/prompt-settings.ts";
import { isResultArea, resultFileLifetime } from "./project-temp-layout.ts";
import { fileAssociationsFileName } from "../shared/file-associations.ts";
import { interfaceLocaleFile, isInterfaceLocaleTag } from "../shared/interface-locales.ts";

/** The unit of ownership is the package, including all App instances within it. */
export function packageDataSegment(kind: unknown, id: unknown): string | undefined {
  if (typeof id !== "string") return;
  if (kind === "theme") return workspaceThemeId.test(id) ? "theme." + id : undefined;
  if (kind !== "app" && kind !== "plugin" && kind !== "skill") return;
  try {
    const parts = extensionDataSegments(id, kind);
    if (parts.length === 1 && !/[. ]$/.test(parts[0]!)) return parts[0];
  } catch { /* Invalid identity, not a path. */ }
}
export function packageDataIdentity(segment: string): StoragePackageIdentity | undefined {
  const dot = segment.indexOf(".");
  if (dot < 1) return;
  const kind = segment.slice(0, dot) as StoragePackageIdentity["kind"];
  try {
    const id = decodeURIComponent(segment.slice(dot + 1));
    if (packageDataSegment(kind, id) === segment) return { kind, id };
  } catch { /* Malformed percent escape. */ }
}

const rootFiles = new Set(["settings.json", "models.json", "app-launcher.json", fileAssociationsFileName, ...Object.values(promptFileNames).flat()]);
const pinoryFiles = new Set(["app-launches.json", "media-tasks.json", "media-tasks.json.bak", "platform-activity.json",
  "platform-reminders.json", "workspace-access.json"]);
const packageDirs = new Set(["apps", "extensions", "skills", "themes"]);
const atomic = (name: string) => name.replace(/\.(?:\d+\.)?[a-f0-9-]{36}\.(?:partial|tmp)$/, "");
type Entry = "file" | "directory" | "either";

/** Structural rules for project .pi, not the installation's global .pi.
 * Within an assigned package or dependency tree the package owns its filenames. */
export function projectPiCategory(parts: readonly string[], entry: Entry = "either"): StorageCategory {
  const [root, child, leaf, name] = parts;
  const file = (depth: number) => parts.length === depth && entry !== "directory";
  const dir = (depth: number) => parts.length > depth || parts.length === depth && entry !== "file";
  if (!root) return dir(0) ? "other" : "unrecognized";
  if (rootFiles.has(atomic(root)) && file(1)) return "other";
  if (!dir(1)) return "unrecognized";
  if (root === "locales" && (!child || isInterfaceLocaleTag(child) && dir(2) &&
    (!leaf || file(3) && interfaceLocaleFile.test(atomic(leaf))))) return "other";
  if (packageDirs.has(root)) {
    if (!child) return "programs";
    if (child.startsWith(".")) return /^\..+\.(?:stage|backup)-[a-f0-9-]{36}(?:\.\w+)?$/.test(child) ? "other" : "unrecognized";
    if (root === "themes") {
      if (!workspaceThemeId.test(child)) return "unrecognized";
      if (parts.length === 2) return dir(2) ? "programs" : "unrecognized";
      if (parts.length === 3 && leaf === "theme.json") return file(3) ? "programs" : "unrecognized";
      if (leaf !== "locales" && file(parts.length) && themeWebPath.test(parts.slice(2).join("/"))) return "programs";
      if (leaf !== "locales" && parts.length <= 5 && dir(parts.length) &&
          parts.slice(2).every(part => /^[a-z][a-z0-9_-]*$/.test(part) && part !== "node_modules")) return "programs";
      if (parts.length === 3 && ["assets", "styles", "locales"].includes(leaf ?? "")) return dir(3) ? "programs" : "unrecognized";
      if (leaf === "locales" && file(4) && themeLocaleTag(`locales/${name}`)) return "programs";
      if (parts.length >= 4) {
        const assetPath = parts.slice(2).join("/");
        const image = /^assets\/(?:[a-z0-9]+(?:[-_][a-z0-9]+)*\/)*[a-z0-9]+(?:[-_][a-z0-9]+)*\.png$/.test(assetPath);
        const style = /^styles\/[a-z0-9]+(?:[-_][a-z0-9]+)*\.css$/.test(assetPath);
        const imageDirectory = assetPath === "assets" ||
          /^assets\/(?:[a-z0-9]+(?:[-_][a-z0-9]+)*\/?)+$/.test(assetPath) && !assetPath.endsWith(".png");
        const styleDirectory = assetPath === "styles";
        return (image || style) && file(parts.length) || (imageDirectory || styleDirectory) && dir(parts.length)
          ? "programs" : "unrecognized";
      }
      return "unrecognized";
    }
    return dir(2) || file(2) && (root === "extensions" && /\.(js|ts)$/.test(child) || root === "skills" && /\.md$/i.test(child)) ? "programs" : "unrecognized";
  }
  if (root === "dependencies") return !child || (child === ".cache" || /^[a-f0-9]{32}$/.test(child)) && dir(2) ? "programs" : "unrecognized";
  if (root === "data") {
    if (!child) return "extensionData";
    const owner = packageDataIdentity(child);
    return owner && dir(2) && (owner.kind !== "theme" || !leaf ||
      file(3) && ["state.json", "preferences.json"].includes(atomic(leaf))) ? "extensionData" : "unrecognized";
  }
  if (root === "agents") {
    if (!child) return "agents";
    if (/^[\w-]{1,100}$/.test(child) && dir(2) && (!leaf ||
      file(3) && ["agent.json", "AGENTS.md"].includes(atomic(leaf)) ||
      ["sessions", "sessions-trash", "session-index"].includes(leaf) && dir(3) &&
      (!name || file(4) && (leaf === "session-index" ? /^[a-f0-9]{64}\.json$/.test(atomic(name)) : name.endsWith(".jsonl"))))) return "agents";
  }
  if (root === "tmp" && (!child || isResultArea(child) && dir(2) &&
    (!leaf || file(3) && resultFileLifetime(child, leaf) !== undefined))) return "other";
  if (root === "prompts" && (!child || file(2) && /\.md$/i.test(child))) return "other";
  // Pi's package manager owns the git/npm resource source caches.
  if (root === "npm" || root === "git") return "programs";
  if (root === "pinory" && (!child || file(2) && (pinoryFiles.has(atomic(child)) || /^(agent-state|background)\.sqlite(?:-wal|-shm|-journal)?$/.test(child)) ||
    child === "security" && dir(2) && (!leaf || file(3) && ["permission-usage.json", "execution-audit.jsonl"].includes(atomic(leaf))) ||
    child === "background-repairs" && dir(2) && (!leaf || file(3) && /^[a-f0-9]{64}\.json$/.test(atomic(leaf))))) return "other";
  return "unrecognized";
}

/** Managed writers can use an allocated private directory, never invent one. */
export function projectPiWriteIssue(project: string | undefined, target: string, entry: Entry = "either"): string | undefined {
  if (!project) return;
  const parts = relative(resolve(project), resolve(project, target)).split(sep);
  if ((process.platform === "win32" ? parts[0]?.toLowerCase() : parts[0]) !== ".pi") return;
  const rest = parts.slice(1);
  // Windows resolves directory casing and trailing periods/spaces as aliases.
  if (process.platform === "win32" && rest.some(p => /[:]|[. ]$/.test(p))) return "项目 .pi 不接受路径别名";
  if (projectPiCategory(rest, entry) === "unrecognized") return "此位置不属于 Pinory 定义的项目数据。普通文件请保存在 .pi 以外。";
  if (["data", "dependencies"].includes(rest[0]!) && rest[1]) {
    const slot = join(project, ".pi", rest[0]!, rest[1]);
    if (!lstatSync(slot, { throwIfNoEntry: false })?.isDirectory()) return "扩展或主题的数据目录只能由宿主分配";
  }
  if (["apps","extensions","skills"].includes(rest[0]!) && rest[1] &&
    !lstatSync(join(project, ".pi", rest[0]!, rest[1]), { throwIfNoEntry: false }))
    return "请通过安装或导入添加项目扩展。开发中的文件可以放在普通项目目录。";
}
