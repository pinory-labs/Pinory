import { randomUUID } from "node:crypto";
import { pathKey } from "./path-utils.ts";
import { projectAgentState, indexAgentSession } from "./agent-state.ts";
import { defaultProjectAgentId, resolveProjectAgent } from "./project-agents.ts";

type Owner = { projectDir: string; extensionId: string; extensionKind: "app" | "plugin"; agentId?: string; installation?: string };
export type AppSessionBinding = { projectDir: string; identity: string; agentId: string; sessionId: string; initialized: boolean };
/** UI selection never changes the owner of a durable application conversation. */
export function reserveAppAgentSession(owner: Owner, key: string): AppSessionBinding {
  const route = JSON.stringify([pathKey(owner.projectDir), owner.extensionKind, owner.extensionId, owner.agentId ?? "default-route", key, owner.installation ? pathKey(owner.installation) : ""]);
  const db = projectAgentState(owner.projectDir);
  const existing = db.prepare("SELECT agent_id FROM bindings WHERE identity=?").get(route);
  const agentId = resolveProjectAgent(owner.projectDir, existing ? String(existing.agent_id) : owner.agentId ?? defaultProjectAgentId(owner.projectDir)).agentId;
  const identity = route;
  db.prepare("INSERT OR IGNORE INTO bindings VALUES (?,?,?,0)").run(identity, agentId, randomUUID());
  const saved = db.prepare("SELECT agent_id,session_id,initialized FROM bindings WHERE identity=?").get(identity)!;
  indexAgentSession(owner.projectDir, agentId, String(saved.session_id), "app", owner.extensionId);
  return { projectDir: owner.projectDir, identity, agentId, sessionId: String(saved.session_id), initialized: Boolean(saved.initialized) };
}
export function markAppAgentSessionInitialized(binding: AppSessionBinding): void {
  const changed = projectAgentState(binding.projectDir).prepare("UPDATE bindings SET initialized=1 WHERE identity=? AND session_id=?").run(binding.identity, binding.sessionId);
  if (!changed.changes) throw new Error("应用会话记录丢失");
}
export function appAgentSessionInitialized(binding: AppSessionBinding): boolean {
  const saved = projectAgentState(binding.projectDir).prepare("SELECT initialized FROM bindings WHERE identity=? AND session_id=?").get(binding.identity, binding.sessionId);
  if (!saved) throw new Error("应用会话记录已改变");
  return Boolean(saved.initialized);
}
