import { useEffect, useState } from "react";
import type { DependencyPreparation } from "../../shared/extension-runtime";
import { useUiText } from "../app/interface-messages";
import { formatBytes } from "../app/workspace-preferences";

export function preparationFailureMessage(text: ReturnType<typeof useUiText>, reason?: string, state?: DependencyPreparation) {
  if (state?.progress?.stage === "lock-mismatch") return text("dependencyLockMismatch", { name: state.progress.name });
  if (reason === "storage" && state?.missingBytes) return text("dependencySpaceNeeded", { size: formatBytes(state.missingBytes) });
  return text(reason === "approval" ? "dependencyApprovalFailed" : reason === "storage" ? "dependencyDiskFull" : reason === "timeout" ? "dependencyTimeout"
    : reason === "download" ? "dependencyDownloadFailed" : reason === "install" ? "dependencyInstallFailed" : "dependencyActivityFailed");
}

export function AppPreparationStatus({ preparation }: { preparation: DependencyPreparation }) {
  const text = useUiText();
  const { phase, progress } = preparation;
  const [elapsed, setElapsed] = useState(() => Math.floor(preparation.elapsedMs / 1000));
  useEffect(() => {
    const start = performance.now() - preparation.elapsedMs;
    const timer = setInterval(() => setElapsed(Math.floor((performance.now() - start) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [phase]);
  const title = progress?.stage === "packages" ? text("dependencyPackages")
    : progress?.stage === "runtime" ? text("dependencyRuntime")
    : progress?.stage === "extracting" ? text("dependencyExtracting")
    : progress?.stage === "installing" ? text("dependencyInstalling")
    : progress?.stage === "checking" ? text("dependencyChecking")
    : text(phase === "approval" ? "dependencyApproval" : phase === "offline" ? "dependencyOffline" : "dependencyOnline");
  const download = progress?.stage === "packages" || progress?.stage === "runtime" ? progress : undefined;
  const total = download?.stage === "packages" ? download.totalBytes : download?.total;
  const percent = download && total ? Math.min(100, Math.floor(download.received / total * 100)) : undefined;
  return <div className="app-host-status app-preparation" role="status">
    <span>{title}</span>
    {download && <progress aria-label={title} max={100} value={percent} />}
    <span className="app-preparation-details" aria-live="off">
      {download?.stage === "packages" && <span>{text("dependencyVerified", { count: download.completed, total: download.total })}</span>}
      {download && <span>{formatBytes(download.received)}{total ? ` / ${formatBytes(total)} (${percent}%)` : ""}</span>}
      <span>{text("dependencyElapsed", { seconds: elapsed })}</span>
    </span>
  </div>;
}
