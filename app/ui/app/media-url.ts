export function resolveMediaUrl(url: string, projectId?: string, projectPath?: string): string {
  const value = url.trim();
  if (!value) return "";
  if (/^(?:https?:|data:|blob:)/i.test(value)) return value;
  if (value.startsWith("/api/")) return value;
  const path = mediaProjectRelativePath(value, projectPath);
  if (!path || !projectId) return "";
  return "/api/attachments?operation=download&projectId=" + encodeURIComponent(projectId) + "&path=" + encodeURIComponent(path) + "&inline=1";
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
  if (!value || value.split("/").some(part => part === "..")) return "";
  return value;
}
