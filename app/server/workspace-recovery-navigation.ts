import type { IncomingMessage, ServerResponse } from "node:http";
import { safeWorkspacePath } from "../shared/workspace-routes.ts";

export const isRecoveryEntry = (path: string) => [safeWorkspacePath, safeWorkspacePath + "/", "/safe-mode.html"].includes(path);

/** The static document asks for confirmation. Only a trusted navigation receives an automatic entry. */
export function recoveryDocument(html: string, request: IncomingMessage, response: ServerResponse, url: URL) {
  response.setHeader("X-Frame-Options", "DENY");
  response.setHeader("Content-Security-Policy", "frame-ancestors 'none'");
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Vary", "Sec-Fetch-Site, Referer");
  if (url.searchParams.get("confirm") === "1" || url.searchParams.get("startup") === "unavailable") return html;
  const site = request.headers["sec-fetch-site"];
  const source = request.headers.referer;
  // Browsers on insecure LAN origins may omit Fetch Metadata. Accept their same-host HTTP referrer.
  const referrer = source && URL.canParse(source) ? new URL(source) : undefined;
  const scheme = "encrypted" in request.socket && request.socket.encrypted ? "https:" : "http:";
  const sameOrigin = referrer?.protocol === scheme && referrer.host === request.headers.host;
  return site === "none" || site === "same-origin" || !site && sameOrigin
    ? html.replace("<head>", '<head><meta name="pinory-recovery-entry" content="direct">') : html;
}
