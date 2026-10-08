import type { JsonValue, ExtensionServerApiRequest } from "../../../../plugin-runtime/pinory-host.ts";
import {
  controlPiTaskRun,
  createPiTask,
  createPiTodo,
  deletePiTask,
  readPiTasksConfig,
  updatePiTask,
  writePiTasksSettings
} from "./task-config.ts";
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
      return createPiTask(projectDir, request.body.draft);
    case "update-task":
      return updatePiTask(projectDir, readString(request.body, "taskId"), request.body);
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

function readString(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  if (typeof value !== "string") throw new Error("Invalid request");
  return value;
}
