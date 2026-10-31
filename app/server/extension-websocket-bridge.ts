import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { getAppConnectionById } from "../core/apps/service.ts";
import { callExtensionWebSocketApi } from "./extension-server-api.ts";

export function upgradeExtensionBusiness(request: IncomingMessage, socket: Duplex, head: Buffer, options: {
  findProject: (id: string) => { path: string } | undefined;
  authenticated: (request: IncomingMessage) => boolean;
}): boolean {
  const url = new URL(request.url ?? "/", "http://localhost");
  const view = url.pathname.match(/^\/api\/apps\/view\/([^/]+)\/_api\/([^/]+)(\/.*)?$/);
  const extension = url.pathname.match(/^\/api\/extensions\/http\/(app|plugin)\/([^/]+)\/([^/]+)\/([^/]+)(\/.*)?$/);
  if (!view && !extension) return false;
  // Opaque App iframes use their unguessable live view URL, exactly as business
  // HTTP does. General extension panels require a host login and same origin.
  const origin = request.headers.origin;
  const sameOrigin = (() => { try { return new URL(String(origin)).host === request.headers.host && ["http:", "https:"].includes(new URL(String(origin)).protocol); } catch { return false; } })();
  if (request.method !== "GET" || request.headers.upgrade?.toLowerCase() !== "websocket" || (!sameOrigin && !(view && origin === "null"))) {
    socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n"); return true;
  }
  void (async () => {
    if (view) {
      const connection = getAppConnectionById(view[1]!);
      await callExtensionWebSocketApi({ projectDir: connection.projectDir, extensionKind: "app", extensionId: connection.packageId,
        appConnectionId: connection.id,
        apiId: decodeURIComponent(view[2]!), request, socket, head, url, businessPath: view[3] ?? "/",
        signal: connection.controller.signal, boundary: { dataScopes: connection.view.definition.dataScopes } });
    } else {
      if (!options.authenticated(request)) { socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n"); return; }
      const project = options.findProject(decodeURIComponent(extension![2]!));
      if (!project) throw new Error("Project not found");
      await callExtensionWebSocketApi({ projectDir: project.path, extensionKind: extension![1] as "app" | "plugin", extensionId: decodeURIComponent(extension![3]!),
        apiId: decodeURIComponent(extension![4]!), request, socket, head, url, businessPath: extension![5] ?? "/" });
    }
  })().catch(() => { socket.destroy(); });
  return true;
}
