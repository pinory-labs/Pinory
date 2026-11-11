import { Fragment } from "react";
import { DialogFrame } from "./DialogFrame";
import "./app-details-dialog.css";

type Startup = { backend?: unknown; totalMs?: unknown; dependencyPreparationMs?: unknown; processStartMs?: unknown; initializationMs?: unknown };
type Runtime = { id?: unknown; startup?: Startup | null };
type WorkerFailure = { code?: unknown; exitCode?: unknown; signal?: unknown; message?: unknown; pid?: unknown; threadId?: unknown };
type McpRuntime = { stage?: unknown; status?: unknown; elapsedMs?: unknown; backend?: unknown };
type AppDetails = Record<string, unknown>;

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function text(value: unknown, fallback: string): string {
  return value === undefined || value === null || value === "" ? fallback : String(value);
}

function duration(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return "—";
  return (value / 1000).toFixed(value < 10_000 ? 2 : 1) + " 秒";
}

export function AppDetailsDialog({ details, onClose }: { details: AppDetails; onClose: () => void }) {
  const runtimes = Array.isArray(details.runtimes)
    ? details.runtimes.map(value => object(value) as Runtime | undefined).filter((value): value is Runtime => Boolean(value))
    : [];
  const workerFailure = object(details.workerFailure) as WorkerFailure | undefined;
  const mcpRuntime = object(object(details.mcp)?.runtime) as McpRuntime | undefined;
  const hasRuntimeDetails = Boolean(workerFailure || mcpRuntime || runtimes.some(runtime => runtime.startup) || details.detailError);

  return <DialogFrame title="应用信息" onClose={onClose} footer={<button type="button" onClick={onClose}>关闭</button>}>
    {Boolean(details.label) && <p className="app-detail-name">{text(details.label, "")}</p>}
    {Boolean(details.description) && <p className="app-detail-description">{text(details.description, "")}</p>}
    <dl className="app-detail-facts">
      <dt>版本</dt><dd>{text(details.packageVersion, "未声明")}</dd>
      <dt>状态</dt><dd>{text(details.status, details.error ? "操作未完成" : "运行中")}</dd>
    </dl>
    {hasRuntimeDetails && <section className="app-runtime-diagnostics">
      <h3>运行诊断</h3>
      <dl className="app-detail-facts">
        {mcpRuntime && <>
          <dt>MCP 阶段</dt><dd>{text(mcpRuntime.stage, "未知")} / {text(mcpRuntime.status, "未知")}</dd>
          {mcpRuntime.elapsedMs !== undefined && <><dt>MCP 耗时</dt><dd>{duration(mcpRuntime.elapsedMs)}</dd></>}
          {mcpRuntime.backend && <><dt>执行后端</dt><dd>{text(mcpRuntime.backend, "")}</dd></>}
        </>}
        {runtimes.map((runtime, index) => runtime.startup && <Fragment key={text(runtime.id, String(index))}>
          <dt>Worker 启动{runtimes.length > 1 ? ` ${index + 1}` : ""}</dt>
          <dd>{text(runtime.startup.backend, "未知后端")}，总计 {duration(runtime.startup.totalMs)}；依赖准备 {duration(runtime.startup.dependencyPreparationMs)}；进程启动 {duration(runtime.startup.processStartMs)}；模块初始化 {duration(runtime.startup.initializationMs)}</dd>
        </Fragment>)}
        {workerFailure && <>
          <dt>Worker 状态</dt><dd>异常退出{workerFailure.code ? ` (${text(workerFailure.code, "")})` : ""}</dd>
          {workerFailure.exitCode !== undefined && <><dt>退出码</dt><dd>{text(workerFailure.exitCode, "")}</dd></>}
          {workerFailure.signal && <><dt>退出信号</dt><dd>{text(workerFailure.signal, "")}</dd></>}
          {workerFailure.message && <><dt>退出原因</dt><dd className="app-detail-error">{text(workerFailure.message, "")}</dd></>}
          {workerFailure.pid && <><dt>进程</dt><dd>{text(workerFailure.pid, "")}{workerFailure.threadId ? ` / 线程 ${text(workerFailure.threadId, "")}` : ""}</dd></>}
        </>}
      </dl>
      {Boolean(details.detailError) && <p className="app-detail-hint">诊断读取失败：{text(details.detailError, "")}</p>}
    </section>}
    {Boolean(details.error) && <p className="app-detail-error" role="alert">{text(details.error, "操作未完成")}</p>}
    {Boolean(details.unavailable) && <p className="app-detail-hint">保存好内容后，可在应用菜单中选择“重新载入”来恢复连接。</p>}
  </DialogFrame>;
}
