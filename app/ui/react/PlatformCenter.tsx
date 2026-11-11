import { useEffect, useMemo, useRef, useState } from "react";
import { appLaunchUrl, readAppLaunchOptions } from "../../shared/app-launch";
import { currentLaunchId, promptAppInstall, updateBadge, type AppLaunchDialog } from "../app/app-platform";
import "./platform-center.css";

type ActivityRow = { key: string; unread: boolean; remindersEnabled: boolean; projectId: string; packageId: string };
export type PlatformCenterProps = { dark: boolean; launchDialog?: AppLaunchDialog; onClose: () => void };

export function PlatformCenter(props: PlatformCenterProps) {
  const [launchMessage, setLaunchMessage] = useState("");
  const [exclusive, setExclusive] = useState(true);
  const [agentPanel, setAgentPanel] = useState(false);
  const launchAddress = useRef<HTMLInputElement>(null);
  const loading = useRef(false);
  const dialogKey = props.launchDialog ? `${props.launchDialog.launch.id}:${props.launchDialog.action}` : "";
  const launchUrl = useMemo(() => props.launchDialog
    ? new URL(appLaunchUrl(props.launchDialog.launch.url, { exclusive, agentPanel }), location.origin).href : "",
  [props.launchDialog?.launch.url, exclusive, agentPanel]);
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const canInstall = Boolean(props.launchDialog && location.href === launchUrl && !ios);
  const canShare = typeof navigator.share === "function";

  useEffect(() => {
    setLaunchMessage("");
    const options = readAppLaunchOptions(new URL(location.href));
    setExclusive(options.exclusive || props.launchDialog?.action === "install");
    setAgentPanel(options.agentPanel);
  }, [dialogKey]);

  useEffect(() => { setLaunchMessage(""); }, [exclusive, agentPanel]);

  useEffect(() => {
    let stopped = false;
    const controller = new AbortController();
    async function api(body: Record<string, unknown>) {
      const response = await fetch("/api/apps/activity", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: controller.signal });
      const value = await response.json();
      if (!response.ok) throw new Error(value.error ?? "无法读取工作记录");
      return value;
    }
    async function syncBadge(rows: ActivityRow[]) {
      const id = currentLaunchId();
      let scope: { projectId: string; packageId: string } | undefined;
      if (id) {
        const response = await fetch(`/api/apps/launch-resolve?id=${id}`, { signal: controller.signal });
        if (!response.ok) return;
        scope = await response.json();
      }
      const count = rows.filter(item => item.unread && item.remindersEnabled
        && (!scope || item.projectId === scope.projectId && item.packageId === scope.packageId)).length;
      await updateBadge(count);
    }
    async function refresh() {
      if (loading.current || stopped || document.visibilityState === "hidden") return;
      loading.current = true;
      try {
        const rows = (await api({ action: "list" })).items as ActivityRow[];
        if (stopped) return;
        await syncBadge(rows);
      } catch {
        // Activity polling is advisory and must not interrupt the active App.
      } finally { loading.current = false; }
    }
    void refresh();
    const timer = window.setInterval(() => void refresh(), 5000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      stopped = true;
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);

  async function copy() {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("clipboard unavailable");
      await navigator.clipboard.writeText(launchUrl);
      setLaunchMessage("链接已复制");
    } catch {
      const input = launchAddress.current;
      input?.focus();
      input?.select();
      let copied = false;
      try { copied = Boolean(input && document.execCommand("copy")); } catch { /* Clipboard fallback is unavailable. */ }
      setLaunchMessage(copied ? "链接已复制" : "复制失败，请选中上方地址后复制");
    }
  }

  async function share() {
    try { await navigator.share({ title: props.launchDialog?.launch.name, url: launchUrl }); }
    catch (error) { if ((error as Error).name !== "AbortError") setLaunchMessage("分享未完成，请复制链接。"); }
  }

  async function install() {
    if (!props.launchDialog) return;
    if (!await promptAppInstall(props.launchDialog.launch.id)) setLaunchMessage("请从浏览器菜单选择“安装应用”或“添加到主屏幕”。");
  }

  if (!props.launchDialog) return null;
  const isInstall = props.launchDialog.action === "install";
  return <div className={`platform-center-shade${props.dark ? " dark" : ""}`} onClick={event => { if (event.target === event.currentTarget) props.onClose(); }}>
    <section className="platform-center platform-launch" role="dialog" aria-modal="true" aria-label={isInstall ? "添加到主屏幕" : "分享应用链接"}
      onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); props.onClose(); } }}>
      <header><strong>{isInstall ? "添加到主屏幕" : "分享应用链接"}</strong><button type="button" aria-label="关闭" onClick={props.onClose}>×</button></header>
      <div className="launch-title"><img src={`${props.launchDialog.launch.url}icon.png`} width="48" height="48" alt="" /><strong>{props.launchDialog.launch.name}</strong></div>
      <p>打开此项目中的应用，并继续当前会话。需要登录时，登录后会继续打开。</p>
      <div className="launch-options">
        <label><input type="checkbox" checked={exclusive} onChange={event => setExclusive(event.currentTarget.checked)} />独占模式</label>
        <p>只显示应用和“…”菜单。</p>
        {exclusive && <label><input type="checkbox" checked={agentPanel} onChange={event => setAgentPanel(event.currentTarget.checked)} />提供右栏 Agent 会话</label>}
        {exclusive && <p>推荐使用应用内的 Agent 功能；需要应用自身支持。</p>}
      </div>
      <input ref={launchAddress} readOnly value={launchUrl} aria-label="应用地址" onFocus={event => event.currentTarget.select()} />
      {isInstall && (ios
        ? <p>在 Safari 中打开下方入口，点击“分享”→“添加到主屏幕”。如果当前是主屏幕 Web App，请复制链接后到 Safari 打开。iOS 不提供网页直接安装的接口。</p>
        : <p>复制此地址，在浏览器中打开后，从浏览器菜单选择“安装应用”或“添加到主屏幕”。</p>)}
      <div className="activity-actions"><button type="button" onClick={() => void copy()}>复制链接</button><a href={launchUrl} target="_blank" rel="noopener">打开入口</a>
        {canShare && <button type="button" onClick={() => void share()}>分享链接</button>}
        {canInstall && <button type="button" onClick={() => void install()}>安装应用</button>}
      </div>
      {launchMessage && <p role="status">{launchMessage}</p>}
    </section>
  </div>;
}
