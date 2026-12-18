import { resolveFileLink } from "../../resources/extension-runtime/file-links.ts";
import { parseSiteLink } from "../../resources/extension-runtime/site-reference.ts";
import { isolatedProjectMount, type ExecutionMode } from "./execution-mode.ts";

/** Recognize file actions for rendering without making an access decision. */
export function isChatFileHref(href: string): boolean {
  return !!href && !href.startsWith("#") && (/^(?:file:\/\/|pinory-site:|[a-z]:[\\/])/i.test(href) || !/^[a-z][a-z\d+.-]*:/i.test(href));
}

/** Resolve the link in the project's current path namespace, before file authorization. */
export function chatFileLink(href: string, projectPath: string, mode: ExecutionMode) {
  const local = mode === "host-unrestricted";
  let site;
  try { site = parseSiteLink(href); }
  catch { return { kind: "invalid", message: "Invalid site reference" } as const; }
  href = site?.href ?? href;
  if (!local && /^(?:[a-z]:[\\/]|\\\\|file:\/\/\/[a-z]:\/)/i.test(href.trim())) return { kind: "outside-project" } as const;
  const link = resolveFileLink(href, local ? projectPath : isolatedProjectMount);
  if (link.kind !== "file") return link;
  const native = /^(?:\/|[a-z]:)/i.test(link.path);
  if (native && !local) return { kind: "outside-project" } as const;
  return { ...link, ...(site && {siteEntry:site.siteEntry}), scope: native ? "native" as const : "project" as const };
}
