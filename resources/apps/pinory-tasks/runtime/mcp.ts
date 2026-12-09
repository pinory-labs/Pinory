import { join } from "node:path";
import { mkdirSync } from "node:fs";
import { z } from "zod/v4";
import { createAppServer, appResult, type AppMcpContext } from "../../../extension-runtime/app-server.ts";
import { notifyAppDataChanged } from "../../../extension-runtime/app-data-changed.ts";
import { handleTaskServerApi } from "./lib/server-api.ts";
import { dataDir } from "./lib/task-domain.ts";
import { heartbeatSettingsPatchSchema } from "./lib/task-settings.ts";
import { botTaskCommand } from "../../../extension-runtime/bot-task-contract.ts";
const servers = new Map<string, ReturnType<typeof createAppServer>>();
const draftSchema = z.object({ title: z.string(), mode: z.enum(["todo", "reminder", "agent"]), prompt: z.string().optional(),
  scheduleKind: z.enum(["none", "once", "interval", "preset", "cron"]), onceAt: z.string().optional(), everyMs: z.number().nullable().optional(), firstDelayMs: z.number().nullable().optional(),
  schedulePreset: z.string().optional(), cronExpr: z.string().optional(), cronTz: z.string().optional(), delivery: z.enum(["headless", "current-session", "new-session", "channel", "none"]).optional(),
  channelTarget: z.string().optional(), executionMode: z.enum(["single", "loop"]).optional(), loopMaxSteps: z.number().optional(), loopMaxMinutes: z.number().optional()
}).passthrough();
export async function handleMcp(request: Request, context: AppMcpContext): Promise<Response> {
  let server = servers.get(context.projectDir);
  if (!server) {
    const botTasks = context.pinory.botTasks;
    if (!botTasks) mkdirSync(dataDir(context.projectDir), { recursive: true });
    const call = (body: Record<string, unknown>, signal?: AbortSignal) => handleTaskServerApi({ body, signal, context: { ...context, agentDir: context.pinory.agentDir, apiId: "tasks" } });
    const resourceUri = "ui://pinory-tasks/main.html";
    server = createAppServer({ name: "pinory-tasks", resourceUri, htmlPath: join(import.meta.dirname, "../ui/dist/index.html"),
      stateUri: "tasks://project/state", readState: () => botTasks ? botTasks.manage({ action: "list" }) : call({ action: "read-config" }),
      ...(!botTasks ? { watchPaths: [dataDir(context.projectDir), join(context.projectDir, ".pi/settings.json")],
        notifyChanged: () => notifyAppDataChanged("pinory-tasks", context.projectDir) } : {}),
      configure(mcp, changed) {
        const ui = { ui: { resourceUri } };
        if (botTasks) {
          mcp.registerTool("tasks.read", { description: "Read the scheduled tasks and recent runs for this Bot conversation",
            inputSchema: z.object({}), annotations: { readOnlyHint: true } },
          async (_args, extra) => appResult(await botTasks.manage({ action: "list" }, extra.mcpReq.signal)));
          mcp.registerTool("tasks.manage", { description: "Create, edit, pause or delete a scheduled message for this Bot conversation. "
            + "Use time and an IANA time zone for daily schedules, or sendAt for a single time. Saving a plan does not mean it has run. "
            + "Only the author's interactive conversation can manage plans this way. For other destinations or account usage, use the Tasks App.",
            inputSchema: botTaskCommand },
          async (args, extra) => appResult(await botTasks.manage(args, extra.mcpReq.signal)));
          return;
        }
        mcp.registerTool("tasks.read", { description: "Read tasks, schedules, heartbeat and recent runs in this project", inputSchema: z.object({}), _meta: ui, annotations: { readOnlyHint: true } }, async () => appResult(await call({ action: "read-config" })));
        mcp.registerTool("tasks.manage", { description: "Create/edit/delete a task, generate a draft, change App-owned heartbeat settings or execute/control a run. create-todo/create-draft need text; create-task needs draft; update-task/delete-task/run-task need taskId; run-control needs runId and actionValue. current-session binds the initiating session when saved, keeps that address on edits and executes without an open UI; UI supplies sessionTarget, Agent calls inherit their initiating session. new-session creates a real Pinory conversation per run and records its sessionId. Saving a task does not mean it has executed or been delivered; queued means execution or approval is pending. A run-task response waits for execution to finish; inspect run.status and run.message for errors, skips and approval failures. Never silently change delivery or write task storage to work around an error. Heartbeat edits use write-settings with heartbeat. Host service configuration is managed in extension settings.",
          inputSchema: z.object({ action: z.enum(["write-settings", "create-draft", "create-todo", "create-task", "update-task", "delete-task", "run-control", "run-task"]),
            text: z.string().optional(), draft: draftSchema.optional(), taskId: z.string().optional(), title: z.string().optional(), completed: z.boolean().optional(), enabled: z.boolean().optional(),
            sessionTarget: z.object({ sessionId: z.string().min(1), createSession: z.boolean() }).optional(),
            heartbeat: heartbeatSettingsPatchSchema.optional(), runId: z.string().optional(), actionValue: z.enum(["pause", "resume", "cancel"]).optional()
          }).passthrough(), _meta: ui }, async (args, extra) => {
          const result = await call(args, extra.mcpReq.signal); if (args.action !== "create-draft") changed(); return appResult(result);
        });
      } });
    servers.set(context.projectDir, server);
  }
  return server.fetch(request);
}
