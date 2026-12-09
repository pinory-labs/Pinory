import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { isWebHostAllowed, type WebAccessSettings } from "../core/web-settings.ts";
import { HttpError } from "./http.ts";

export function assertSameOrigin(request: IncomingMessage): void {
  if (!request.headers.origin) return; // Local CLI clients do not send browser origins.
  try {
    const origin = new URL(request.headers.origin);
    if (["http:", "https:"].includes(origin.protocol) && origin.host === request.headers.host) return;
  } catch { /* reject */ }
  throw new HttpError(403, "认证请求来源无效");
}

export function rejectDisallowedWebHost(request: IncomingMessage, response: ServerResponse, settings: WebAccessSettings): boolean {
  if (isWebHostAllowed(request.headers.host, settings)) return false;
  response.writeHead(403, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
  response.end("此访问地址未获允许。局域网设备名和 IP 默认可访问；自定义域名请加入全局 settings.json 的 pinory.web.allowedHosts，并重启服务。如已设置拒绝规则或关闭 allowLocalHosts，请检查该配置。\n");
  return true;
}

export function rejectDisallowedWebUpgrade(request: IncomingMessage, socket: Duplex, settings: WebAccessSettings): void {
  if (isWebHostAllowed(request.headers.host, settings)) return;
  socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
  socket.destroy();
}
