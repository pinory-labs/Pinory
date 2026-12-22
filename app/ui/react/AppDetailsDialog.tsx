import { useUiText, type UiText } from "../app/interface-messages";
import type { AppDetails } from "../app/app-workspace-controller";
import { Fragment } from "react";
import { DialogFrame } from "./DialogFrame";
import "./app-details-dialog.css";

type Startup = { backend?: unknown; totalMs?: unknown; dependencyPreparationMs?: unknown; processStartMs?: unknown; initializationMs?: unknown };
type Runtime = { id?: unknown; startup?: Startup | null };
type WorkerFailure = { code?: unknown; exitCode?: unknown; signal?: unknown; message?: unknown; pid?: unknown; threadId?: unknown };
type McpRuntime = { stage?: unknown; status?: unknown; elapsedMs?: unknown; backend?: unknown };

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function text(value: unknown, fallback: string): string {
  return value === undefined || value === null || value === "" ? fallback : String(value);
}

function duration(translate: UiText, value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return "—";
  return translate("appDuration", { seconds: (value / 1000).toFixed(value < 10_000 ? 2 : 1) });
}

export function AppDetailsDialog({ details, onClose }: { details: AppDetails; onClose: () => void }) {
  const translate = useUiText();
  const runtimes = Array.isArray(details.runtimes)
    ? details.runtimes.map(value => object(value) as Runtime | undefined).filter((value): value is Runtime => Boolean(value))
    : [];
  const workerFailure = object(details.workerFailure) as WorkerFailure | undefined;
  const mcpRuntime = object(object(details.mcp)?.runtime) as McpRuntime | undefined;
  const hasRuntimeDetails = Boolean(workerFailure || mcpRuntime || runtimes.some(runtime => runtime.startup) || details.detailError);

  return <DialogFrame title={translate("appDetails")} onClose={onClose} footer={<button type="button" onClick={onClose}>{translate("closeAction")}</button>}>
    {Boolean(details.label) && <p className="app-detail-name">{text(details.label, "")}</p>}
    {Boolean(details.description) && <p className="app-detail-description">{text(details.description, "")}</p>}
    <dl className="app-detail-facts">
      <dt>{translate("versionLabel")}</dt><dd>{text(details.packageVersion, translate("notDeclared"))}</dd>
      <dt>{translate("statusLabel")}</dt><dd>{translate(details.statusKey ?? (details.error ? "operationIncomplete" : "runningLabel"))}</dd>
    </dl>
    {hasRuntimeDetails && <section className="app-runtime-diagnostics">
      <h3>{translate("runtimeDiagnostics")}</h3>
      <dl className="app-detail-facts">
        {mcpRuntime && <>
          <dt>{translate("mcpStage")}</dt><dd>{text(mcpRuntime.stage, translate("unknownLabel"))} / {text(mcpRuntime.status, translate("unknownLabel"))}</dd>
          {mcpRuntime.elapsedMs !== undefined && <><dt>{translate("mcpElapsed")}</dt><dd>{duration(translate, mcpRuntime.elapsedMs)}</dd></>}
          {mcpRuntime.backend && <><dt>{translate("executionBackend")}</dt><dd>{text(mcpRuntime.backend, "")}</dd></>}
        </>}
        {runtimes.map((runtime, index) => runtime.startup && <Fragment key={text(runtime.id, String(index))}>
          <dt>{translate("workerStartup")}{runtimes.length > 1 ? ` ${index + 1}` : ""}</dt>
          <dd>{translate("appStartupBreakdown", {
            backend: text(runtime.startup.backend, translate("unknownBackend")), total: duration(translate, runtime.startup.totalMs),
            dependencies: duration(translate, runtime.startup.dependencyPreparationMs), process: duration(translate, runtime.startup.processStartMs),
            initialization: duration(translate, runtime.startup.initializationMs),
          })}</dd>
        </Fragment>)}
        {workerFailure && <>
          <dt>{translate("workerStatus")}</dt><dd>{translate("workerExited")}{workerFailure.code ? ` (${text(workerFailure.code, "")})` : ""}</dd>
          {workerFailure.exitCode !== undefined && <><dt>{translate("exitCode")}</dt><dd>{text(workerFailure.exitCode, "")}</dd></>}
          {workerFailure.signal && <><dt>{translate("exitSignal")}</dt><dd>{text(workerFailure.signal, "")}</dd></>}
          {workerFailure.message && <><dt>{translate("exitReason")}</dt><dd className="app-detail-error">{text(workerFailure.message, "")}</dd></>}
          {workerFailure.pid && <><dt>{translate("processLabel")}</dt><dd>{text(workerFailure.pid, "")}{workerFailure.threadId ? translate("workerThreadSuffix", { v1: text(workerFailure.threadId, "") }) : ""}</dd></>}
        </>}
      </dl>
      {Boolean(details.detailError) && <p className="app-detail-hint">{translate("diagnosticsReadFailed")}{text(details.detailError, "")}</p>}
    </section>}
    {Boolean(details.error) && <p className="app-detail-error" role="alert">{text(details.error, translate("operationIncomplete"))}</p>}
    {Boolean(details.unavailable) && <p className="app-detail-hint">{translate("reloadAppConnectionHint")}</p>}
  </DialogFrame>;
}
