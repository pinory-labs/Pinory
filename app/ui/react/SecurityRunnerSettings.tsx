import { currentInterfaceText, useUiText } from "../app/interface-messages";
import { useEffect, useRef, useState } from "react";
import type { RunnerConfig } from "../../core/security/runner-config";
import type { ExecutionMode } from "../../shared/execution-mode";
import "./security-runner-settings.css";

type Status = {
  config: RunnerConfig;
  effective: RunnerConfig & { overridden: { runtime: boolean; image: boolean; network: boolean; dnsServers: boolean; probeTarget: boolean } };
  strictConfigured: boolean;
  backend?: string;
  reason?: string;
  preparation?: { state: string; message: string };
  platform: string;
  buildDirectory: string;
  wslDistributions: string[];
};

export type SecurityRunnerSettingsProps = { executionMode: ExecutionMode };

async function requestJson(url: string, signal: AbortSignal, options?: RequestInit) {
  const response = await fetch(url, { ...options, signal });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? currentInterfaceText()("runnerServiceUnavailable"));
  return data;
}

export function SecurityRunnerSettings({ executionMode }: SecurityRunnerSettingsProps) {
  const text = useUiText();
  const [status, setStatus] = useState<Status | null>(null);
  const [runtime, setRuntime] = useState<RunnerConfig["runtime"]>("auto");
  const [image, setImage] = useState("pinory-security-runner:supervisor-v4");
  const [network, setNetwork] = useState("bridge");
  const [dnsInput, setDnsInput] = useState("");
  const [probeTarget, setProbeTarget] = useState("");
  const [wslDistribution, setWslDistribution] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const requests = useRef(new Set<AbortController>());
  const busyRef = useRef(false);
  const disposed = useRef(false);

  function trackRequest() {
    const controller = new AbortController();
    requests.current.add(controller);
    return controller;
  }

  function apply(value: Status) {
    setStatus(value);
    setRuntime(value.effective.runtime);
    setImage(value.effective.image || "pinory-security-runner:supervisor-v4");
    setNetwork(value.effective.network);
    setDnsInput(value.effective.dnsServers.join(", "));
    setProbeTarget(value.effective.probeTarget);
    setWslDistribution(value.config.wslDistribution ?? "");
  }

  useEffect(() => {
    disposed.current = false;
    const controller = trackRequest();
    queueMicrotask(() => {
      if (disposed.current) return;
      void requestJson("/api/security/runner-status", controller.signal)
        .then(value => { if (!disposed.current) apply(value); })
        .catch(error => { if (!disposed.current && !controller.signal.aborted) { setMessage(error instanceof Error ? error.message : String(error)); setFailed(true); } })
        .finally(() => requests.current.delete(controller));
    });
    return () => {
      disposed.current = true;
      controller.abort();
      requests.current.delete(controller);
    };
  }, []);

  useEffect(() => () => {
    for (const controller of requests.current) controller.abort();
    requests.current.clear();
  }, []);

  async function saveAndCheck() {
    if (busyRef.current || !status) return;
    busyRef.current = true;
    setBusy(true);
    setMessage(text("runnerPreparingHint"));
    setFailed(false);
    let pollBusy = false;
    const poll = setInterval(async () => {
      if (!busyRef.current || pollBusy) return;
      pollBusy = true;
      const controller = trackRequest();
      try { apply(await requestJson("/api/security/runner-status", controller.signal)); }
      catch { /* The final action request owns the visible failure state. */ }
      finally { requests.current.delete(controller); pollBusy = false; }
    }, 1000);

    const controller = trackRequest();
    try {
      const previous = status;
      apply(await requestJson("/api/security/runner-config", controller.signal, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ backend: "container",
          runtime: previous.platform === "win32" ? "docker" : previous.effective.overridden.runtime ? previous.config.runtime : runtime,
          image: previous.effective.overridden.image ? previous.config.image : image,
          network: previous.effective.overridden.network ? previous.config.network : network,
          dnsServers: previous.effective.overridden.dnsServers ? previous.config.dnsServers : dnsInput.split(/[\s,]+/).filter(Boolean),
          probeTarget: previous.effective.overridden.probeTarget ? previous.config.probeTarget : probeTarget,
          wslDistribution })
      }));
      const result = await requestJson("/api/security/runner-check", controller.signal, { method: "POST" }) as { ready: boolean; message: string };
      setMessage(result.message);
      setFailed(!result.ready);
      apply(await requestJson("/api/security/runner-status", controller.signal));
    } catch (error) {
      if (!controller.signal.aborted) { setMessage(error instanceof Error ? error.message : String(error)); setFailed(true); }
    } finally {
      requests.current.delete(controller);
      clearInterval(poll);
      busyRef.current = false;
      if (!disposed.current) setBusy(false);
    }
  }

  const statusLabel = busy || status?.preparation?.state === "preparing" ? text("runnerPreparing")
    : status?.preparation?.state === "ready" ? text("runnerCheckPassed")
      : status?.preparation?.state === "failed" ? text("runnerCheckFailed")
        : status?.strictConfigured ? text("runnerReady") : text("runnerNotPrepared");

  return <details className="runner-setup">
    <summary>{text("isolationEnvironment")} {status && <span>{statusLabel}</span>}</summary>
    <div className="runner-setup-body">
      {executionMode === "host-unrestricted" && <p>{text("runnerNotNeeded")}</p>}
      <p>{text("runnerDockerRequirement")}</p>
      <p>{text("runnerAppliesToDevice")}</p>
      {status?.platform === "win32"
        ? <p>{text("runnerWindowsSetupHint")}</p>
        : <p>{text("runnerFirstSetupHint")}</p>}
      {!message && status?.reason && <p className="runner-result error" role="status">{status.reason}</p>}
      {!message && status?.preparation && <p className={`runner-result${status.preparation.state === "failed" ? " error" : ""}`} role="status">{status.preparation.message}</p>}
      <button type="button" className="primary" disabled={busy || !status} onClick={() => void saveAndCheck()}>{busy ? text("runnerPrepareInProgress") : text("runnerPrepareAction")}</button>
      {message && <p className={`runner-result${failed ? " error" : ""}`} role="status">{message}</p>}
      <details className="advanced-settings">
        <summary>{text("runnerDeploymentOptions")} <span>{text("runnerDeploymentOptionsHint")}</span></summary>
        <div className="runner-setup-body">
          <p>{text("runnerBackendDocker")}</p>
          {status?.platform === "win32" && <label className="field-line wide-field">{text("wslDistribution")}
            <select value={wslDistribution} disabled={busy} onChange={event => setWslDistribution(event.target.value)}>
              <option value="">{text("autoSelect")}</option>{status.wslDistributions.map(name => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>}
          <p>{text("runnerReuseHint")}</p>
          {status?.platform !== "win32" && <label className="field-line wide-field">{text("containerExecutable")}
            <select value={runtime} disabled={busy || status?.effective.overridden.runtime} onChange={event => setRuntime(event.target.value as RunnerConfig["runtime"])}>
              <option value="auto">{text("autoSelect")}</option><option value="docker">Docker</option><option value="podman">Podman</option>
            </select>
          </label>}
          <label className="field-line wide-field">{text("containerImage")}<input value={image} placeholder="pinory-security-runner:supervisor-v4" disabled={busy || status?.effective.overridden.image} onChange={event => setImage(event.target.value)} /></label>
          <label className="field-line wide-field">{text("containerNetwork")}<input value={network} placeholder="bridge" disabled={busy || status?.effective.overridden.network} onChange={event => setNetwork(event.target.value)} /></label>
          <small>{text("containerNetworkHint")}</small>
          <label className="field-line wide-field">{text("dnsServers")}<input value={dnsInput} placeholder={text("dnsServerHint")} disabled={busy || status?.effective.overridden.dnsServers} onChange={event => setDnsInput(event.target.value)} /></label>
          <label className="field-line wide-field">{text("networkTestAddress")}<input value={probeTarget} placeholder={text("networkTestAddressHint")} disabled={busy || status?.effective.overridden.probeTarget} onChange={event => setProbeTarget(event.target.value)} /></label>
          <small>{text("networkTestHint")}</small>
          {status?.buildDirectory && <small>{text("installationFolderPrefix")}{status.buildDirectory}</small>}
        </div>
      </details>
    </div>
  </details>;
}
