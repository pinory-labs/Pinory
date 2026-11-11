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
  if (!response.ok) throw new Error(data.error ?? "无法连接环境配置服务");
  return data;
}

export function SecurityRunnerSettings({ executionMode }: SecurityRunnerSettingsProps) {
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
    setMessage("正在准备环境并检查文件、网络隔离。首次安装或构建镜像可能需要数分钟…");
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

  const statusLabel = busy || status?.preparation?.state === "preparing" ? "正在准备"
    : status?.preparation?.state === "ready" ? "检查通过"
      : status?.preparation?.state === "failed" ? "检查未通过"
        : status?.strictConfigured ? "环境可用" : "需要准备";

  return <details className="runner-setup">
    <summary>隔离环境 {status && <span>{statusLabel}</span>}</summary>
    <div className="runner-setup-body">
      {executionMode === "host-unrestricted" && <p>当前项目使用本机完整访问，不需要隔离环境。</p>}
      <p>Windows、Linux 和 macOS 的项目隔离统一使用 Docker 容器。容器不可用时，项目任务会停止，不会改为本机执行。</p>
      <p>准备结果适用于这台设备上的所有项目。</p>
      {status?.platform === "win32"
        ? <p>Windows 首次准备可能需要 WSL 2 和一次系统重启；Pinory 会自动准备其余环境，按系统提示完成后再检查。</p>
        : <p>首次准备可能需要下载隔离运行环境。缺少系统前置条件时，Pinory 会显示具体原因。</p>}
      {!message && status?.reason && <p className="runner-result error" role="status">{status.reason}</p>}
      {!message && status?.preparation && <p className={`runner-result${status.preparation.state === "failed" ? " error" : ""}`} role="status">{status.preparation.message}</p>}
      <button type="button" className="primary" disabled={busy || !status} onClick={() => void saveAndCheck()}>{busy ? "正在准备并检查…" : "自动准备并检查"}</button>
      {message && <p className={`runner-result${failed ? " error" : ""}`} role="status">{message}</p>}
      <details className="advanced-settings">
        <summary>本机部署选项 <span>一般无需修改</span></summary>
        <div className="runner-setup-body">
          <p>隔离后端：Docker 容器</p>
          {status?.platform === "win32" && <label className="field-line wide-field">WSL 发行版
            <select value={wslDistribution} disabled={busy} onChange={event => setWslDistribution(event.target.value)}>
              <option value="">自动选择</option>{status.wslDistributions.map(name => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>}
          <p>同一项目的任务复用一个环境。Pinory 退出或切换该项目的运行模式时会停止并保留；再次使用直接启动。删除项目或修改固定隔离配置时才移除容器。</p>
          {status?.platform !== "win32" && <label className="field-line wide-field">容器程序
            <select value={runtime} disabled={busy || status?.effective.overridden.runtime} onChange={event => setRuntime(event.target.value as RunnerConfig["runtime"])}>
              <option value="auto">自动选择</option><option value="docker">Docker</option><option value="podman">Podman</option>
            </select>
          </label>}
          <label className="field-line wide-field">镜像名称<input value={image} placeholder="pinory-security-runner:supervisor-v4" disabled={busy || status?.effective.overridden.image} onChange={event => setImage(event.target.value)} /></label>
          <label className="field-line wide-field">容器网络<input value={network} placeholder="bridge" disabled={busy || status?.effective.overridden.network} onChange={event => setNetwork(event.target.value)} /></label>
          <small>默认 bridge 为每个项目环境建立带内置 DNS 的独立桥接网络，随环境回收；自定义网络按管理员配置使用。禁止联网的任务始终使用禁网环境。</small>
          <label className="field-line wide-field">DNS 服务器<input value={dnsInput} placeholder="留空使用引擎默认值，或用逗号分隔 IP" disabled={busy || status?.effective.overridden.dnsServers} onChange={event => setDnsInput(event.target.value)} /></label>
          <label className="field-line wide-field">网络连通测试地址<input value={probeTarget} placeholder="可选，例如 database.example:1433" disabled={busy || status?.effective.overridden.probeTarget} onChange={event => setProbeTarget(event.target.value)} /></label>
          <small>填写后额外检查沙箱中的 DNS 和 TCP 连接。不填写仍会检查文件隔离和禁网效果。</small>
          {status?.buildDirectory && <small>安装目录：{status.buildDirectory}</small>}
        </div>
      </details>
    </div>
  </details>;
}
