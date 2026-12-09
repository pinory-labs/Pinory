import { text } from "./language";
import type { createAppClient } from "../../../extension-runtime/app-client.ts";
let client: ReturnType<typeof createAppClient>;
export function installBrowserClient(value: typeof client) { client = value; }
export function withBrowserLoading<T>(operation: () => Promise<T>) { return client.withLoading(operation); }
function endpoint() { return client.httpUrl("browser"); }
export function screenWsUrl(ticket: string): string {
  const url = new URL(endpoint(), window.location.href);
  url.pathname = url.pathname.replace(/\/$/, "") + "/display";
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set("display_ticket", ticket); return url.href;
}
async function send(body: unknown) {
  const response = await fetch(endpoint(), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error ?? text("browserConnectionFailed", { v1: String(response.status) }));
  return value;
}
export function browserRequest(_projectId: string, action: string, viewerId?: string, payload?: Record<string, unknown>) {
  return send({ action, viewerId, payload });
}
export async function browserTool(_projectId: string, name: string, args: Record<string, unknown> = {}) {
  const result = await send({ action: "tool", name, arguments: args });
  if (result.isError) throw new Error(result.structuredContent?.message ?? result.content?.[0]?.text ?? text("browserActionFailed"));
  return result.structuredContent;
}
