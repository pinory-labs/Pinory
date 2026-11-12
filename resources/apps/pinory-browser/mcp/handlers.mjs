import { callTool, jobs, manager, tools } from "../lib/tools.mjs";
import { assertAgentControl } from "../lib/manual-control.mjs";
import { formatToolError, getToolErrorReport } from "../lib/error-report.mjs";
export { tools };
export async function shutdownBrowser() {
  await jobs.shutdown();
  const result = await manager.shutdown({ preserveManaged: false });
  if (result.failures) throw new Error(`Browser shutdown incomplete: ${result.failures} Profile(s) remain locked`);
  return result;
}
export async function handleTool(params, context = {}) {
    try {
      const session = params.arguments?.session;
      const epoch = session && manager.sessions.has(session) ? assertAgentControl(session) : undefined;
      const value = await callTool(params.name, params.arguments ?? {}, context);
      if (epoch !== undefined && manager.sessions.has(session)) {
        try { assertAgentControl(session, epoch); }
        catch (error) {
          if (value?.status !== "waiting_for_user") throw error;
          // Only the checkpoint identifier/status may return while a human can type credentials.
          return { content: [{ type: "text", text: JSON.stringify({ runId: value.runId, status: value.status, completedSteps: value.completedSteps, reason: "人工接管，请交还控制权后恢复原任务" }) }],
            structuredContent: { runId: value.runId, status: value.status, completedSteps: value.completedSteps, reason: "manual-control" }, isError: false };
        }
      }
      return {
        content: [{ type: "text", text: formatResult(value) }],
        structuredContent: structuredResult(value),
        isError: false
      };
    } catch (error) {
      if (error?.name === "AbortError" || context.signal?.aborted) throw error;
      const report = getToolErrorReport(error, { tool: params.name, args: params.arguments ?? {} });
      return {
        content: [{ type: "text", text: formatToolError(report) }],
        structuredContent: report,
        isError: true
      };
    }
  }

function formatResult(value) {
  if (value && typeof value === "object" && typeof value.text === "string" && value.data) return value.text;
  return JSON.stringify(sanitizeJson(value), null, 2);
}

function sanitizeJson(value) {
  if (value === undefined) return null;
  return JSON.parse(JSON.stringify(value));
}

function structuredResult(value) {
  const json = sanitizeJson(value);
  if (json && typeof json === "object" && !Array.isArray(json)) return json;
  return Array.isArray(json) ? { items: json } : { value: json };
}
