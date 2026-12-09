import { resolveFileLink } from "../../../resources/extension-runtime/file-links.ts";
import { parseSiteLink } from "../../../resources/extension-runtime/site-reference.ts";
import { isolatedProjectMount, type ExecutionMode } from "../../shared/execution-mode.ts";

/** Select a file reference, never a browser-local file URL. The attachment
 * service authorizes that reference again at inspection and download time. */
export function chatFileLink(href: string, projectPath: string, mode: ExecutionMode | undefined) {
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
