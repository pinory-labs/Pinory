/** Hermes screen-connection.ts/screen-state.ts adaptation, MIT, commit 79af3f6c. */
export type DisplayLease = { active: boolean; heldByCurrentPanel: boolean; epoch?: number; expiresInMs?: number };
export function screenWsUrl(ticket: string): string {
  const url = new URL("/api/display/ws", window.location.href); url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set("display_ticket", ticket); return url.toString();
}
export async function browserRequest(projectId: string, action: string, viewerId?: string, payload?: Record<string, unknown>): Promise<any> {
  const response = await fetch("/api/browser", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId, action, viewerId, payload }) });
  const value = await response.json(); if (!response.ok) throw new Error(value.error ?? `浏览器连接失败 (${response.status})`); return value;
}
export async function browserTool(projectId: string, name: string, args: Record<string, unknown> = {}): Promise<any> {
  const response = await fetch("/api/browser", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId, action: "tool", name, arguments: args }) });
  const result = await response.json(); if (!response.ok || result.isError) throw new Error(result.error ?? result.structuredContent?.message ?? result.content?.[0]?.text ?? "浏览器操作失败");
  return result.structuredContent;
}
