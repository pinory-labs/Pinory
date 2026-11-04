import { readFileSync } from "node:fs";
import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import { watchAppFiles } from "./app-file-watcher.mjs";

export type AppMcpContext = { projectDir: string; packageDir: string; extensionId: string; extensionKind: "app" | "plugin"; pinory: import("./pinory-host.ts").PinoryHostApi };
/** Package helper around the official serving entry. Business schemas and data stay in the package. */
export function createAppServer(options: {
  name: string; resourceUri: string; htmlPath: string; stateUri: string;
  readState: () => unknown | Promise<unknown>; configure: (server: McpServer, changed: () => void) => void;
  watchPaths?: string[];
  watchIgnoredDirectories?: string[];
  notifyChanged?: () => void;
}) {
  let changeTimer: ReturnType<typeof setTimeout> | undefined;
  const resourceChanged = () => {
    if (changeTimer) return;
    changeTimer = setTimeout(() => { changeTimer = undefined; handler.notify.resourceUpdated(options.stateUri); }, 75);
    changeTimer.unref();
  };
  const changed = () => { options.notifyChanged?.(); resourceChanged(); };
  let watchUsers = 0, stopWatching: (() => void) | undefined;
  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: options.name, version: "1.0.0" }, { supportedProtocolVersions: ["2026-07-28"], capabilities: { resources: { subscribe: true } } });
    server.registerResource("view", options.resourceUri, { mimeType: "text/html;profile=mcp-app" }, async uri => ({ contents: [{ uri: uri.href, mimeType: "text/html;profile=mcp-app", text: readFileSync(options.htmlPath, "utf8") }] }));
    server.registerResource("state", options.stateUri, { mimeType: "application/json" }, async uri => ({ contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(await options.readState()) }] }));
    options.configure(server, changed); return server;
  }, { legacy: "reject", responseMode: "auto", keepAliveMs: 0 });
  return {
    changed,
    async fetch(request: Request) {
      let stop: (() => void) | undefined;
      if (request.method === "POST") {
        const body = await request.clone().json().catch(() => ({})) as { method?: string };
        if (body.method === "subscriptions/listen") {
          if (watchUsers++ === 0) stopWatching = watchAppFiles(options.watchPaths ?? [], resourceChanged, { ignoredDirectories: options.watchIgnoredDirectories });
          let stopped = false;
          stop = () => {
            if (stopped) return;
            stopped = true;
            if (--watchUsers === 0) { stopWatching?.(); stopWatching = undefined; }
            request.signal.removeEventListener("abort", stop!);
          };
          request.signal.addEventListener("abort", stop, { once: true });
          if (request.signal.aborted) stop();
        }
      }
      try {
        const response = await handler.fetch(request);
        if (!stop || !response.body || response.status >= 400) { stop?.(); return response; }
        const reader = response.body.getReader();
        const body = new ReadableStream<Uint8Array>({
          async pull(controller) {
            try { const item = await reader.read(); if (item.done) { stop?.(); controller.close(); } else controller.enqueue(item.value); }
            catch (error) { stop?.(); controller.error(error); }
          },
          async cancel(reason) { stop?.(); await reader.cancel(reason); }
        });
        return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
      }
      catch (error) { stop?.(); throw error; }
    }
  };
}
export const appResult = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }], structuredContent: value as Record<string, unknown> });
