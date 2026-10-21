import { join } from "node:path";
import { readFileSync } from "node:fs";
import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import { z } from "zod/v4";
import { clean, readState, saveRule, scan, summarizePlan, toggleRule } from "./domain.ts";

const servers = new Map<string, ReturnType<typeof createMcpHandler>>();
const result = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }], structuredContent: value });
const rootSchema = z.object({ roots: z.array(z.string().min(1)).min(1).max(20), ruleIds: z.array(z.string()).optional() });
const readSchema = z.object({ planId: z.string().optional(), offset: z.number().int().min(0).optional(), limit: z.number().int().min(1).max(500).optional() });
const cleanSchema = z.object({ planId: z.string().min(1), selectionMode: z.enum(["none", "default", "all", "explicit"]), findingIds: z.array(z.string()).max(50000).optional(), excludedFindingIds: z.array(z.string()).max(50000).optional(), confirmation: z.literal("确认清理") });
const ruleSchema = z.object({ id: z.string().optional(), name: z.string().min(1).max(120), description: z.string().min(1).max(500), category: z.string().max(80).optional(), risk: z.enum(["safe", "review", "data"]).optional(), enabled: z.boolean().optional(), condition: z.object({ type: z.enum(["pathContains", "extension", "largeUnknown"]), patterns: z.array(z.string()).optional(), extensions: z.array(z.string()).optional(), minBytes: z.number().optional() }), aiAnalysis: z.object({ enabled: z.boolean(), instruction: z.string() }).optional() });

export async function handleMcp(request: Request, context: { projectDir: string; packageDir: string; pinory: { data: { project?: string } } }) {
  let server = servers.get(context.projectDir);
  if (!server) {
    const dataDir = context.pinory.data.project;
    if (!dataDir) throw new Error("Project data directory is unavailable");
    const resourceUri = "ui://pinory-disk-cleaner/main.html";
    server = createMcpHandler(() => {
      const mcp = new McpServer({ name: "pinory-disk-cleaner", version: "0.3.2" }, { supportedProtocolVersions: ["2026-07-28"], capabilities: { resources: { subscribe: true } } });
      mcp.registerResource("view", resourceUri, { mimeType: "text/html;profile=mcp-app" }, uri => ({ contents: [{ uri: uri.href, mimeType: "text/html;profile=mcp-app", text: readFileSync(join(context.packageDir, "ui/dist/index.html"), "utf8") }] }));
      const stateUri = "disk-cleaner://project/state";
      mcp.registerResource("state", stateUri, { mimeType: "application/json" }, uri => ({ contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(readState(dataDir)) }] }));
      const ui = { ui: { resourceUri } };
      mcp.registerTool("disk_cleaner.read", { description: "读取清理规则和扫描计划摘要；可按计划 ID 分页读取 finding，避免返回整个磁盘扫描结果", inputSchema: readSchema, annotations: { readOnlyHint: true }, _meta: ui }, async args => result(readState(dataDir, args)));
      mcp.registerTool("disk_cleaner.scan", { description: "仅扫描用户选定的盘符或目录，生成可确认的清理计划，不修改文件；返回摘要，详细 finding 可按计划分页读取", inputSchema: rootSchema, annotations: { readOnlyHint: true }, _meta: ui }, async args => {
        const plan = scan(dataDir, args.roots, args.ruleIds);
        server?.notify.resourceUpdated(stateUri);
        return result(summarizePlan(plan));
      });
      mcp.registerTool("disk_cleaner.clean", { description: "清理用户在 App 中选择并确认的项目；选择范围绑定到扫描计划，不能由模型直接调用", inputSchema: cleanSchema, _meta: { ui: { resourceUri, visibility: ["app"] } } }, async (args, extra) => {
        const progressToken = extra.mcpReq._meta?.progressToken;
        const value = await clean(dataDir, args.planId, { mode: args.selectionMode, findingIds: args.findingIds, excludedFindingIds: args.excludedFindingIds }, args.confirmation,
          async (progress, total, message) => { if (progressToken !== undefined) await extra.mcpReq.notify({ method: "notifications/progress", params: { progressToken, progress, total, message } }).catch(() => {}); });
        server?.notify.resourceUpdated(stateUri);
        return result(value);
      });
      mcp.registerTool("disk_cleaner.save_rule", { description: "保存或版本化用户自定义规则；AI 分析只能作为规则建议，仍由用户显式保存", inputSchema: ruleSchema, _meta: ui }, async args => { const value = saveRule(dataDir, args); server?.notify.resourceUpdated(stateUri); return result(value); });
      mcp.registerTool("disk_cleaner.toggle_rule", { description: "启用或停用规则，内置规则不会被自定义规则覆盖", inputSchema: z.object({ id: z.string(), enabled: z.boolean() }), _meta: ui }, async args => { const value = toggleRule(dataDir, args.id, args.enabled); server?.notify.resourceUpdated(stateUri); return result({ rules: value }); });
      return mcp;
    }, { legacy: "reject", responseMode: "auto", keepAliveMs: 0 });
    servers.set(context.projectDir, server);
  }
  return server.fetch(request);
}
