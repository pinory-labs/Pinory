import type { JsonValue, ExtensionServerApiRequest } from "../../../../extension-runtime/pinory-host.ts";
import {
  controlPiTaskRun,
  createPiTask,
  createPiTodo,
  deletePiTask,
  normalizePiTaskDraft,
  readPiTasksConfig,
  updatePiTask,
  writePiTasksSettings
} from "./task-config.ts";
import { readCustomTasks } from "./task-domain.ts";
import { createTaskDraft } from "./task-draft.ts";
import { runPiTask } from "../index.ts";

export async function handleTaskServerApi(request: ExtensionServerApiRequest): Promise<JsonValue> {
  const action = readString(request.body, "action");
  const projectDir = request.context.projectDir;
  switch (action) {
    case "read-config":
      return readPiTasksConfig(projectDir);
    case "write-settings": {
      const { action: _action, ...patch } = request.body;
      return writePiTasksSettings(projectDir, patch);
    }
    case "create-draft":
      return { draft: await createTaskDraft(readString(request.body, "text"), undefined, projectDir, request.signal) };
    case "create-todo":
      return createPiTodo(projectDir, request.body.text);
    case "create-task":
      if (request.body.draft === undefined) throw new Error("Invalid request");
      return createPiTask(projectDir, request.body.draft, await captureTaskSession(request));
    case "update-task":
      return updatePiTask(projectDir, readString(request.body, "taskId"), request.body, await captureTaskSession(request));
    case "delete-task":
      return deletePiTask(projectDir, readString(request.body, "taskId"));
    case "run-control":
      return controlPiTaskRun(projectDir, readString(request.body, "runId"), readString(request.body, "actionValue"));
    case "run-task":
      return { run: await runPiTask({ cwd: projectDir, taskId: readString(request.body, "taskId"), signal: request.signal }) };
    default:
      throw new Error("Invalid request");
  }
}

async function captureTaskSession(request: ExtensionServerApiRequest) {
  if (request.body.draft === undefined) return undefined;
  const draft = normalizePiTaskDraft(request.body.draft);
  if (draft.mode !== "agent" || draft.delivery !== "current-session" || draft.executionMode === "loop") return undefined;
  const existing = request.body.action === "update-task" ? readCustomTasks(request.context.projectDir).find(task => task.id === request.body.taskId) : undefined;
  if (existing?.sessionTarget) return existing.sessionTarget;
  const target = request.body.sessionTarget as Record<string, unknown> | undefined;
  if (target !== undefined && (!target || typeof target.sessionId !== "string" || !target.sessionId.trim() || typeof target.createSession !== "boolean")) throw new Error("Invalid task session target");
  const api = request.context.pinory;
  const origin = await api.agent.capture({ sessionId: target?.sessionId as string | undefined, createSession: target?.createSession === true });
  try { return { sessionId: origin.sessionId, createSession: target?.createSession === true }; }
  finally { await api.agent.release(origin.id); }
}

function readString(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  if (typeof value !== "string") throw new Error("Invalid request");
  return value;
}
