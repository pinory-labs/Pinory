import type { Session } from "./types";

export async function mutateAgentSession(session: Session, change: { name: string } | { delete: true }): Promise<void> {
  const scope = new URLSearchParams({ projectId: session.projectId });
  if (session.agentId) scope.set("agentId", session.agentId);
  const response = await fetch(`/api/sessions/${encodeURIComponent(session.id)}?${scope}`, "delete" in change
    ? { method: "DELETE" }
    : { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(change) });
  if (!response.ok) {
    const result = await response.json().catch(() => ({})) as { error?: string };
    throw new Error(result.error ?? `HTTP ${response.status}`);
  }
}
