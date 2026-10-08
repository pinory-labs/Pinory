import { App } from "@modelcontextprotocol/ext-apps";
import { z } from "zod/v4";
export type AppHostContext = { project: { id: string; path: string }; packageId: string; instanceId: string; sessionId?: string; sessionPending?: boolean; config: Record<string, unknown>; active: boolean; navigation?: Record<string, unknown>; refreshKey?: number; httpBaseUrl: string };
export type AgentReceipt = { _meta?: Record<string, unknown> };
export type UiTool = { name: string; description: string; inputSchema: { type: "object"; properties?: Record<string, import("../../app/core/types.ts").JsonValue>; required?: string[] }; execute: (args: Record<string, unknown>) => unknown | Promise<unknown> };
// MCP payloads are JSON. Snapshot them before crossing the iframe boundary,
// including nested reactive objects supplied by an App's UI framework.
const json = <T>(value: T): T => JSON.parse(JSON.stringify(value));
export function createAppClient(options: { name: string; init: (context: AppHostContext, theme: string) => void; changed?: (context: AppHostContext, theme: string) => void; resourcesChanged?: () => void; workChanged?: (work: Record<string, unknown>) => void }) {
  const app = new App({ name: options.name, version: "1.0.0" }, { tools: {} }, { autoResize: false });
  let context: AppHostContext | undefined, tools: UiTool[] = [], modelContext: Record<string, unknown> = {}, disposed = false;
  app.onlisttools = async () => ({ tools: tools.map(({ execute: _, ...tool }) => json(tool)) });
  app.oncalltool = async params => {
    const tool = tools.find(tool => tool.name === params.name); if (!tool) throw new Error("UI tool unavailable");
    try { const result = await tool.execute(params.arguments ?? {}); return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: json({ instanceId: context?.instanceId, result }) }; }
    catch (error) { return { isError: true, content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }] }; }
  };
  app.onhostcontextchanged = () => { const host = app.getHostContext(); if (!host) return; context = host.pinory as unknown as AppHostContext; options.changed?.(context, host.theme ?? "light"); };
  app.setNotificationHandler("notifications/resources/updated", () => options.resourcesChanged?.());
  app.setNotificationHandler("pinory/notifications/agent-work", { params: z.record(z.string(), z.unknown()) }, params => options.workChanged?.(params));
  app.onteardown = async () => { disposed = true; return {}; };
  const ready = app.connect().then(() => { const host = app.getHostContext()!; context = host.pinory as unknown as AppHostContext; options.init(context, host.theme ?? "light"); });
  async function call<T>(name: string, args: Record<string, unknown> = {}, options?: { signal?: AbortSignal; onprogress?: (progress: { message?: string; progress: number; total?: number }) => void }): Promise<T> {
    const snapshot = json(args);
    await ready;
    if (disposed) throw new Error("App closed");
    const result = await app.callServerTool({ name, arguments: snapshot }, options);
    if (result.isError) throw new Error(result.content.filter(item => item.type === "text").map(item => item.text).join("\n"));
    return result.structuredContent as T;
  }
  return {
    app, ready, call,
    setTools(value: UiTool[]) { tools = value; if (context) void app.notification({ method: "notifications/tools/list_changed" }); },
    httpUrl(apiId: string, query: Record<string, string> = {}) { if (!context) throw new Error("App not initialized"); return context.httpBaseUrl + encodeURIComponent(apiId) + "?" + new URLSearchParams(query); },
    async updateContext(value: Record<string, unknown>) { modelContext = { ...modelContext, ...json(value) }; await ready; return app.updateModelContext({ structuredContent: modelContext }); },
    async dirty(value: boolean) { modelContext.dirty = value; await ready; return app.updateModelContext({ structuredContent: modelContext }); },
    async compose(text: string) { await ready; return app.callServerTool({ name: "pinory.view.compose", arguments: {text} }); },
    async ask(text: string) { await ready; return await app.sendMessage({ role: "user", content: [{ type: "text", text }] }) as AgentReceipt; },
    async captureAgent(contextSnapshot: Record<string, unknown> = modelContext) {
      const snapshot = json(contextSnapshot);
      const origin = await call<{ id: string; sessionId: string }>("pinory.agent.capture", { context: snapshot });
      let consumed = false;
      return { ...origin,
        async reply(text: string): Promise<AgentReceipt> {
          const work = await call<{ id: string; sessionId: string }>("pinory.agent.reply", { originId: origin.id, text });
          consumed = true;
          return { _meta: { "pinory/requestId": work.id, "pinory/sessionId": work.sessionId } };
        },
        async release() { if (!consumed) { await call("pinory.agent.release", { originId: origin.id }); consumed = true; } }
      };
    },
    async readWork(requestId: string) { return call("pinory.agent.read", { requestId }); },
    async cancelWork(requestId: string) { return call("pinory.agent.cancel", { requestId }); },
    async close() { await ready; return app.callServerTool({ name: "pinory.view.close", arguments: {} }); },
    dispose() { disposed = true; void app.close(); }
  };
}
