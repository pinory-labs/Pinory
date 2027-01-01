import type { IncomingMessage, ServerResponse } from "node:http";
import { ExecutionPolicyError } from "../core/execution-policy.ts";
import { manageProcesses } from "../core/process-management.ts";
import { processManager } from "../core/process-manager.ts";
import { findProject } from "../core/project-store.ts";
import { workspaceProcessSampleLimit } from "../shared/workspace-processes.ts";
import { HttpError, readJsonBody, sendJson } from "./http.ts";
import { assertSameOrigin } from "./web-host-policy.ts";

const handlePattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const isHandle = (value: unknown): value is string => typeof value === "string" && handlePattern.test(value);

/** Only the authenticated workspace dispatches here. Apps and themes get no process API. */
export async function handleWorkspaceProcesses(request: IncomingMessage, response: ServerResponse, url: URL) {
  assertSameOrigin(request);
  if (request.headers["sec-fetch-site"] === "cross-site") throw new HttpError(403, "Cross-site request");
  const project = findProject(url.searchParams.get("projectId") ?? "");
  if (!project) throw new HttpError(404, "Project not found");
  response.setHeader("Cache-Control", "private, no-store");
  if (request.method === "GET") {
    const cursor = url.searchParams.get("cursor") ?? undefined;
    if (cursor !== undefined && !isHandle(cursor)) throw new HttpError(400, "Invalid process cursor");
    try { sendJson(response, 200, processManager.workspaceList(project.path, cursor)); }
    catch (error) {
      if (cursor && (error as { code?: string })?.code === "PROCESS_CURSOR_NOT_FOUND") throw new HttpError(409, "Process list changed");
      throw error;
    }
    return;
  }
  if (request.method !== "POST") throw new HttpError(405, "Method not allowed");
  if (!request.headers["content-type"]?.startsWith("application/json")) throw new HttpError(415, "JSON required");
  const body = await readJsonBody(request, 8 * 1024);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  response.once("close", cancel);
  try {
    if (body.action === "sample" && Array.isArray(body.ids) && body.ids.length <= workspaceProcessSampleLimit && body.ids.every(isHandle)
      && Array.isArray(body.expanded) && body.expanded.length <= body.ids.length && body.expanded.every(isHandle)) {
      const samples = await processManager.sampleWorkspace(project.path, body.ids, new Set(body.expanded), controller.signal);
      if (!controller.signal.aborted) sendJson(response, 200, { samples });
      return;
    }
    if (body.action !== "stop" || !isHandle(body.id) || typeof body.cancelActive !== "boolean")
      throw new HttpError(400, "Invalid process request");
    const result = await manageProcesses({ projectDir: project.path, signal: controller.signal },
      { action: "stop", id: body.id, cancelActive: body.cancelActive });
    if (!controller.signal.aborted) sendJson(response, 200, result);
  } catch (error) {
    if (controller.signal.aborted) return;
    if (error instanceof ExecutionPolicyError) throw new HttpError(403, error.message);
    if ((error as { code?: string })?.code === "PROCESS_HANDLE_NOT_FOUND") throw new HttpError(404, "Process no longer running");
    throw error;
  } finally { response.off("close", cancel); }
}
