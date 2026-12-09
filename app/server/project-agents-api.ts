import type { IncomingMessage, ServerResponse } from "node:http";
import { listProjectAgents, readProjectAgent, createProjectAgent, updateProjectAgent, archiveProjectAgent, withAgentRetirement, setDefaultProjectAgent, ProjectAgentError } from "../core/project-agents.ts";
import { findProject } from "../core/project-store.ts";
import { workspaceShellPolicy } from "../core/workspace-policy.ts";
import type { AgentPreferences } from "../shared/agents.ts";
import { botSourceReadiness } from "../core/bots/source-readiness.ts";
import { BotServiceError } from "../core/bots/failure.ts";
import { HttpError } from "./http.ts";

export async function handleProjectAgentsApi(request: IncomingMessage, response: ServerResponse, url: URL,
  io: { readBody: (request: IncomingMessage) => Promise<Record<string, unknown>>; send: (response: ServerResponse, status: number, value: any) => void }): Promise<boolean> {
  const match = /^\/api\/agents(?:\/([^/]+))?$/.exec(url.pathname);
  if (!match) return false;
  const project = findProject(url.searchParams.get("projectId") ?? "");
  if (!project) { io.send(response, 404, { error: "项目不存在" }); return true; }
  try {
    const id = match[1] ? decodeURIComponent(match[1]) : undefined;
    if (request.method === "GET") {
      io.send(response, 200, id ? { agent: readProjectAgent(project.path, id) }
        : { agents: listProjectAgents(project.path), shellPolicy: workspaceShellPolicy() });
    } else if (request.method === "POST" && !id) {
      const body = await io.readBody(request);
      if (typeof body.description !== "string" || !body.description.trim()) throw new HttpError(400, "请填写 Agent 职责");
      const agent = createProjectAgent(project.path, String(body.name ?? ""), String(body.description ?? ""));
      io.send(response, 201, { agent, agents: listProjectAgents(project.path) });
    } else if (request.method === "PATCH" && id) {
      const body = await io.readBody(request);
      const patch = Object.fromEntries(["name", "description", "instructions", "model", "extensions"].filter(key => key in body).map(key => [key, body[key]]));
      const agent = updateProjectAgent(project.path, id, patch as Partial<AgentPreferences> & { instructions?: string });
      if ("model" in patch || "extensions" in patch) botSourceReadiness.invalidate(project.id);
      if (body.isDefault === true) { setDefaultProjectAgent(project.path, id); agent.isDefault = true; }
      const { invalidateRpcSessionsForAgent } = await import("../core/rpc-manager.ts");
      await invalidateRpcSessionsForAgent(project.path, id);
      io.send(response, 200, { agent, agents: listProjectAgents(project.path) });
    } else if (request.method === "DELETE" && id) {
      const { retireAgentSessions } = await import("../core/rpc-manager.ts");
      const { collaborationManager } = await import("../core/collaboration.ts");
      const { hasActiveAgentWork } = await import("../core/extension-ai.ts");
      if (collaborationManager.hasPendingAgent(project.id, id) || hasActiveAgentWork(project.path, id)) throw new HttpError(409, "Agent 还有未结束工作，请先处理或取消");
      await withAgentRetirement(project.path, id, async () => { await retireAgentSessions(project.path, id); archiveProjectAgent(project.path, id); });
      botSourceReadiness.invalidate(project.id);
      io.send(response, 200, { agents: listProjectAgents(project.path) });
    } else io.send(response, 405, { error: "不支持的操作" });
  } catch (error) {
    if (error instanceof HttpError && error.statusCode < 500) io.send(response, error.statusCode, { error: error.message });
    else if (error instanceof ProjectAgentError) io.send(response, error.statusCode, { error: error.message });
    else if (error instanceof BotServiceError && error.status < 500) io.send(response, error.status, { error: error.message });
    else {
      console.error(`[Pinory] Project Agent API failed for ${request.method} ${url.pathname}`, error);
      io.send(response, 500, { error: "服务器内部错误" });
    }
  }
  return true;
}
