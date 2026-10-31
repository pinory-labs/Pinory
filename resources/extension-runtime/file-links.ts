/** Server paths are resolved against the server project, never the browser OS. */
export type FileLink = { kind: "file"; path: string; fragment: string; line?: number }
  | { kind: "external"; url: string } | { kind: "anchor"; fragment: string }
  | { kind: "invalid"; message: string };

export function resolveFileLink(href: string, projectPath: string, documentPath?: string): FileLink {
  let value = href.trim();
  if (value.startsWith("<") && value.endsWith(">")) value = value.slice(1, -1);
  if (!value || /[\0-\x1f]/.test(value)) return invalid("文件链接无效");
  if (/^(?:https?:|mailto:|tel:)/i.test(value)) return { kind: "external", url: value };
  if (value.startsWith("#")) return { kind: "anchor", fragment: decode(value.slice(1)) };
  if (/^file:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      value = (url.hostname && url.hostname !== "localhost" ? "//" + url.hostname : "") + url.pathname + url.hash;
      if (/^\/[a-z]:\//i.test(value)) value = value.slice(1);
    } catch { return invalid("文件链接无效"); }
  } else if (/^[a-z][a-z\d+.-]*:/i.test(value) && !/^[a-z]:[\\/]/i.test(value)
    && !/^[^:#]+\.[^:#/\\]+:\d+(?::\d+)?(?:#.*)?$/.test(value)) return invalid("不支持这种链接");
  const hash = value.indexOf("#");
  const fragment = hash < 0 ? "" : decode(value.slice(hash + 1));
  value = decode(hash < 0 ? value : value.slice(0, hash)).replace(/\\/g, "/");
  const suffix = /:(\d+)(?::\d+)?$/.exec(value);
  const line = suffix ? Number(suffix[1]) : /^L\d+(?:C\d+)?(?:-L?\d+)?$/i.test(fragment) ? Number(fragment.match(/\d+/)![0]) : undefined;
  if (suffix) value = value.slice(0, suffix.index);
  const root = projectPath.replace(/\\/g, "/").replace(/\/+$/, "") || "/";
  const windows = /^[a-z]:\//i.test(root) || root.startsWith("//");
  if ((!windows && (/^[a-z]:\//i.test(value) || value.startsWith("//"))) || (windows && value.startsWith("/") && !value.startsWith("//"))) return invalid("链接不是当前服务器的文件路径");
  const absolute = /^[a-z]:\//i.test(value) || value.startsWith("/");
  if (!absolute && documentPath) {
    const base = resolveFileLink(documentPath, projectPath);
    if (base.kind !== "file") return base;
    value = base.path.slice(0, base.path.lastIndexOf("/") + 1) + value;
  }
  if (!/^(?:[a-z]:\/|\/)/i.test(value)) value = root + "/" + value;
  const prefixMatch = /^(?:[a-z]:\/|\/\/[^/]+\/[^/]+\/?|\/)/i.exec(value);
  const volume = prefixMatch?.[0].replace(/\/?$/, "/") ?? "/";
  value = value.slice(prefixMatch?.[0].length ?? 0);
  const parts: string[] = [];
  for (const part of value.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") { parts.pop(); }
    else parts.push(part);
  }
  if (parts.some(part => /[\0-\x1f]/.test(part))) return invalid("文件链接无效");
  const normalized = volume + parts.join("/"), prefix = root === "/" ? root : root + "/";
  const inside = windows ? normalized.toLowerCase().startsWith(prefix.toLowerCase()) : normalized.startsWith(prefix);
  const same = windows ? normalized.toLowerCase() === root.toLowerCase() : normalized === root;
  return { kind: "file", path: same ? "" : inside ? normalized.slice(prefix.length) : normalized, fragment, ...(line ? { line } : {}) };
}
function decode(value: string) { try { return decodeURIComponent(value); } catch { return value; } }
function invalid(message: string): FileLink { return { kind: "invalid", message }; }

export type TextLinkPart = { text: string; href?: string };
// Bare dotted identifiers are usually tool names/options, not filenames. Paths
// and explicit Markdown links remain available for every file type.
const bareFileExtension = /\.(?:md|mdx|txt|log|csv|tsv|json|jsonl|ya?ml|toml|xml|html?|css|scss|[cm]?js|[cm]?ts|vue|svelte|jsx|tsx|py|sh|ps1|bat|cmd|go|rs|java|c|h|cpp|hpp|sql|sqlite3?|db|pdf|docx?|xlsx?|pptx?|png|jpe?g|gif|webp|svg|ico|mp[34]|mov|webm|wav|ogg|zip|tar|gz|7z)(?::\d+(?::\d+)?)?(?:#.*)?$/i;
function inlineFileReference(value: string): boolean {
  if (/^(?:https?|file):\/\//i.test(value)) return true;
  if (/^(?:[a-z]:[\\/]|\\\\|\/|\.{1,2}[\\/])/i.test(value)) return true;
  if (/^[^\s]+[\\/]/.test(value)) return true;
  return !value.startsWith(".") && bareFileExtension.test(value);
}
/** Keep prose unchanged; recognize explicit links and paths without parsing code blocks. */
export function textFileLinks(text: string): TextLinkPart[] {
  const pattern = /\[([^\]\n]+)\]\((<[^>\n]+>|[^)\n]+)\)|`([^`\n]+)`|(?:https?|file):\/\/[^\s<>`，。]+|(?:[a-z]:[\\/]|\\\\|\/|\.{1,2}[\\/]|[\w.-]+[\\/])[^\s<>`"'，。；！？、（）\[\]]+/gi;
  const parts: TextLinkPart[] = []; let offset = 0;
  for (const match of text.matchAll(pattern)) {
    let href = match[2] ?? match[3] ?? match[0], label = match[1] ?? match[3] ?? match[0];
    if (match[3] && !inlineFileReference(href)) continue;
    if (!match[1] && !match[3]) { href = href.replace(/[),;:.!?]+$/, ""); label = href; }
    if (!href || (!match[1] && !match[3] && !/\.[a-z\d]{1,10}(?::\d+(?::\d+)?)?(?:#[^\s]*)?$/i.test(href) && !/^https?:/i.test(href))) continue;
    if (match.index! > offset) parts.push({ text: text.slice(offset, match.index) });
    parts.push({ text: label, href }); offset = match.index! + (match[1] || match[3] ? match[0].length : href.length);
  }
  if (offset < text.length) parts.push({ text: text.slice(offset) });
  return parts.length ? parts : [{ text }];
}
