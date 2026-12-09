import { useUiText } from "../app/interface-messages";
import { useEffect, useMemo, useRef, useState } from "react";
import { appLaunchUrl, readAppLaunchOptions } from "../../shared/app-launch";
import { currentLaunchId, promptAppInstall, updateBadge, type AppLaunchDialog } from "../app/app-platform";
import type { WorkspaceActivity, WorkspaceActivityItem } from "../app/workspace-activity";
import "./platform-center.css";

export type PlatformCenterProps = { dark: boolean; launchDialog?: AppLaunchDialog; activity?: WorkspaceActivity; onClose: () => void };

export function PlatformCenter(props: PlatformCenterProps) {
  const text = useUiText();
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
    const activity = props.activity;
    if (!activity || !("setAppBadge" in navigator)) return;
    let stopped = false;
    const controller = new AbortController();
    async function syncBadge(rows: WorkspaceActivityItem[]) {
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
        const rows = await activity!.read();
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
  }, [props.activity]);

  async function copy() {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("clipboard unavailable");
      await navigator.clipboard.writeText(launchUrl);
      setLaunchMessage(text("linkCopied"));
    } catch {
      const input = launchAddress.current;
      input?.focus();
      input?.select();
      let copied = false;
      try { copied = Boolean(input && document.execCommand("copy")); } catch { /* Clipboard fallback is unavailable. */ }
      setLaunchMessage(copied ? text("linkCopied") : text("copyLinkFailed"));
    }
  }

  async function share() {
    try { await navigator.share({ title: props.launchDialog?.launch.name, url: launchUrl }); }
    catch (error) { if ((error as Error).name !== "AbortError") setLaunchMessage(text("shareLinkFailed")); }
  }

  async function install() {
    if (!props.launchDialog) return;
    if (!await promptAppInstall(props.launchDialog.launch.id)) setLaunchMessage(text("browserInstallMenuHint"));
  }

  if (!props.launchDialog) return null;
  const isInstall = props.launchDialog.action === "install";
  return <div className={`platform-center-shade${props.dark ? " dark" : ""}`} onClick={event => { if (event.target === event.currentTarget) props.onClose(); }}>
    <section className="platform-center platform-launch" role="dialog" aria-modal="true" aria-label={isInstall ? text("addToHomeScreen") : text("shareAppLink")}
      onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); props.onClose(); } }}>
      <header><strong>{isInstall ? text("addToHomeScreen") : text("shareAppLink")}</strong><button type="button" aria-label={text("closeAction")} onClick={props.onClose}>×</button></header>
      <div className="launch-title"><img src={`${props.launchDialog.launch.url}icon.png`} width="48" height="48" alt="" /><strong>{props.launchDialog.launch.name}</strong></div>
      <p>{text("appLinkResumeHint")}</p>
      <div className="launch-options">
        <label><input type="checkbox" checked={exclusive} onChange={event => setExclusive(event.currentTarget.checked)} />{text("exclusiveMode")}</label>
        <p>{text("exclusiveModeHint")}</p>
        {exclusive && <label><input type="checkbox" checked={agentPanel} onChange={event => setAgentPanel(event.currentTarget.checked)} />{text("showAgentInRightPanel")}</label>}
        {exclusive && <p>{text("appAgentHint")}</p>}
      </div>
      <input ref={launchAddress} readOnly value={launchUrl} aria-label={text("appAddress")} onFocus={event => event.currentTarget.select()} />
      {isInstall && (ios
        ? <p>{text("installAppOnIos")}</p>
        : <p>{text("installAppByLink")}</p>)}
      <div className="activity-actions"><button type="button" onClick={() => void copy()}>{text("copyLink")}</button><a href={launchUrl} target="_blank" rel="noopener">{text("openAppLink")}</a>
        {canShare && <button type="button" onClick={() => void share()}>{text("shareLink")}</button>}
        {canInstall && <button type="button" onClick={() => void install()}>{text("installApp")}</button>}
      </div>
      {launchMessage && <p role="status">{launchMessage}</p>}
    </section>
  </div>;
}
