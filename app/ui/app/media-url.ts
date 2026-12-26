import { isolatedProjectMount, type ExecutionMode } from "../../shared/execution-mode.ts";

export function chatImageUrl(url: string): string {
  return url.startsWith("/api/attachments?operation=download&") ? `${url}&variant=chat` : url;
}

export function resolveMediaUrl(url: string, projectId?: string, projectPath?: string, mode?: ExecutionMode): string {
  const value = url.trim();
  if (!value) return "";
  if (/^(?:https?:|data:|blob:)/i.test(value)) return value;
  if (value.startsWith("/api/")) return value;
  const path = (mode === "project-isolated" && mediaProjectRelativePath(value, isolatedProjectMount)) || mediaProjectRelativePath(value, projectPath);
  if (!path || !projectId) return "";
  return attachmentImageUrl(projectId, path);
}

export function mediaProjectRelativePath(url: string, projectPath?: string): string {
  let value = url.trim().replace(/\\/g, "/");
  if (!value || value.startsWith("#") || (/^[a-z][a-z0-9+.-]*:/i.test(value) && !/^[a-z]:\//i.test(value))) return "";
  try { value = decodeURIComponent(value); } catch { /* Keep literal file names. */ }
  value = value.replace(/\\/g, "/");
  const windows = /^[a-z]:\//i.test(value) || value.startsWith("//");
  if (windows || value.startsWith("/")) {
    if (!projectPath) return "";
    const root = projectPath.replace(/\\/g, "/").replace(/\/+$/u, "");
    const prefix = root + "/";
    if (!(windows ? value.toLowerCase().startsWith(prefix.toLowerCase()) : value.startsWith(prefix))) return "";
    value = value.slice(prefix.length);
  }
  value = value.replace(/^\.\/+/u, "");
  if (!value || value.startsWith("/") || /^[a-z]:/i.test(value) || value.split("/").some(part => part === "..")) return "";
  return value;
}

/** Use a server-inspected file reference or a validated project-relative path. */
export type AttachmentScope = "project" | "native" | "shared";

export function attachmentImageUrl(projectId: string, path: string, scope: AttachmentScope = "project"): string {
  return "/api/attachments?operation=download&projectId=" + encodeURIComponent(projectId) + "&path=" + encodeURIComponent(path) + "&inline=1&scope=" + scope;
}

/** Only Pinory attachment references take part in Open with. An image URL
 * from a renderer, a data URL or a remote server is not a filesystem path. */
export function attachmentFileReference(src: string, projectId: string) {
  if (!src.startsWith("/api/attachments?")) return;
  const params = new URLSearchParams(src.slice(src.indexOf("?") + 1).split("#", 1)[0]);
  const path = params.get("path");
  if (params.get("operation") !== "download" || params.get("projectId") !== projectId || !path ||
      path.split(/[\\/]/).includes("..") || /[\x00-\x1f]/.test(path)) return;
  const absolute = /^(?:[\\/]|[a-z]:)/i.test(path);
  const scope = params.get("scope") ?? (absolute ? "native" : "project");
  if (/^pinory-share:\/\//i.test(path)) return scope === "shared" ? { path, scope } as const : undefined;
  if (scope === "project" && !absolute) return { path, scope } as const;
  if (scope === "native" && absolute) return { path, scope } as const;
}
