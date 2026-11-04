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
import { readCustomTasks, dataDir } from "./task-domain.ts";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function handleTaskServerApi(request: ExtensionServerApiRequest): Promise<JsonValue> {
  const result = await performTaskAction(request), action = readString(request.body, "action");
  let warning = "";
  if (["write-settings", "create-todo", "create-task", "update-task", "delete-task", "run-control", "run-task"].includes(action)) {
    try {
      const { synchronizePiTasksSchedule } = await import("../index.ts");
      await synchronizePiTasksSchedule(request.context.projectDir);
    }
    catch (error) {
      warning = "数据已保存，后台尚未同步。";
      try { await writeFile(join(dataDir(request.context.projectDir), "background-status.json"), JSON.stringify({ warning, error: String(error).slice(0, 2048), at: Date.now() })); }
      catch (statusError) { console.warn("[Tasks] unable to store background synchronization status", statusError); }
    }
  } else if (action === "read-config") {
    try { warning = JSON.parse(await readFile(join(dataDir(request.context.projectDir), "background-status.json"), "utf8")).warning ?? ""; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("[Tasks] unable to read background synchronization status", error); }
  }
  return warning && result && typeof result === "object" && !Array.isArray(result) ? { ...result, backgroundWarning: warning } : result;
}

async function performTaskAction(request: ExtensionServerApiRequest): Promise<JsonValue> {
  const action = readString(request.body, "action");
  const projectDir = request.context.projectDir;
  switch (action) {
    case "read-config":
      return readPiTasksConfig(projectDir);
    case "write-settings": {
      const { action: _action, ...patch } = request.body;
      return writePiTasksSettings(projectDir, patch);
    }
    case "create-draft": {
      const { createTaskDraft } = await import("./task-draft.ts");
      return { draft: await createTaskDraft(readString(request.body, "text"), undefined, projectDir, request.signal) };
    }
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
    case "run-task": {
      const { runPiTask } = await import("../index.ts");
      return { run: await runPiTask({ cwd: projectDir, taskId: readString(request.body, "taskId"), signal: request.signal }) };
    }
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
