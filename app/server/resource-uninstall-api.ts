import type { IncomingMessage, ServerResponse } from "node:http";
import { ExtensionUninstallRequestError, planExtensionUninstall, uninstallExtension } from "../core/extension-uninstall.ts";
import { PluginTransactionError } from "../core/plugin-transaction.ts";
import type { PluginTransactionResult } from "../core/plugin-transaction.ts";
import type { UninstallResourceKind } from "../shared/extension-uninstall.ts";
import { findAppPackage } from "../core/apps/registry.ts";
import { HttpError } from "./http.ts";

function transactionSummary(transaction: PluginTransactionResult) {
  return {
    rolledBack: transaction.rolledBack,
    phases: transaction.phases.map(({ name, status }) => ({ name, status })),
    ...(transaction.retainedBackupPaths?.length ? { retainedBackupPaths: transaction.retainedBackupPaths } : {}),
  };
}

/** All extension categories use the same uninstall contract and lifecycle. */
export async function handleResourceUninstallApi(options: {
  request: IncomingMessage; response: ServerResponse; url: URL;
  readBody: (request: IncomingMessage) => Promise<Record<string, unknown>>;
  findProject: (id: string) => { path: string } | undefined;
  listProjects: () => { path: string; name?: string }[];
  onChanged: (projectDir: string) => Promise<void>;
}): Promise<boolean> {
  const { request, response, url } = options;
  if (!["/api/resources/uninstall-plan", "/api/resources/uninstall"].includes(url.pathname)) return false;
  const json = (status: number, data: unknown) => { response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }); response.end(JSON.stringify(data)); };
  if (request.method !== "POST") { json(405, { error: "Method not allowed" }); return true; }
  try {
    const body = await options.readBody(request);
    const project = options.findProject(typeof body.projectId === "string" ? body.projectId : "");
    if (!project) { json(404, { error: "Project not found" }); return true; }
    if (typeof body.kind !== "string" || !["app", "plugin", "skill"].includes(body.kind)) throw new HttpError(400, "Invalid extension uninstall request");
    const targetPath = typeof body.targetPath === "string" ? body.targetPath : body.kind === "app" && typeof body.packageId === "string" ? findAppPackage(project.path, body.packageId).path : undefined;
    if (!targetPath) throw new HttpError(400, "Invalid extension uninstall path");
    const context = { projectDir: project.path, kind: body.kind as UninstallResourceKind, targetPath, projects: options.listProjects() };
    if (url.pathname.endsWith("-plan")) json(200, { plan: planExtensionUninstall(context) });
    else {
      if (typeof body.resourceId !== "string" || typeof body.scope !== "string" || !["global", "project"].includes(body.scope) || body.deleteDataPaths !== undefined &&
        (!Array.isArray(body.deleteDataPaths) || body.deleteDataPaths.some(path => typeof path !== "string"))) throw new HttpError(400, "Invalid extension uninstall selection");
      const result = await uninstallExtension({ ...context, resourceId: body.resourceId, scope: body.scope as "global" | "project", deleteDataPaths: body.deleteDataPaths as string[] | undefined });
      // The mutation is already committed. A catalog refresh failure must not look like an uninstall failure.
      let warning: string | undefined;
      try { await options.onChanged(project.path); } catch (error) {
        console.error("[Pinory] Extension catalog refresh failed after uninstall", error);
        warning = "扩展已卸载，但列表刷新失败；请刷新工作台。";
      }
      json(200, { success: true, transaction: transactionSummary(result.transaction), warning });
    }
  } catch (error) {
    if (error instanceof HttpError && error.statusCode < 500) {
      json(error.statusCode, { error: error.message });
    } else if (error instanceof ExtensionUninstallRequestError) {
      json(error.statusCode, { error: error.message });
    } else if (error instanceof PluginTransactionError) {
      console.error("[Pinory] Extension uninstall transaction failed", error);
      const retry = error.transaction.rolledBack && error.transaction.phases.some(phase => phase.name === "cleanup" && phase.status === "failed");
      json(retry ? 409 : 500, { error: retry ? "无法清理隔离依赖，已恢复扩展。请检查容器服务后重试卸载。" : "扩展卸载未能完成",
        ...(retry ? { code: "DEPENDENCY_CLEANUP_FAILED" } : {}), transaction: transactionSummary(error.transaction) });
    } else {
      console.error("[Pinory] Extension uninstall request failed", error);
      json(500, { error: "服务器内部错误" });
    }
  }
  return true;
}
