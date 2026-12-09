import { useUiText, type InterfaceMessage } from "../app/interface-messages";
import { useEffect, useId, useRef, useState } from "react";
import { Bot, Globe2, Settings2, UserRoundPlus, X } from "lucide-react";
import { botInheritsLocalVault, type BotCard, type BotProfilePatch } from "../../shared/bots.ts";
import type { BotHostingStatus } from "../../shared/agents.ts";
import type { AgentSettingsTab } from "../app/agent-workspace-controller.ts";
import { BotProfileSettings } from "./BotProfileSettings.tsx";
import { BotInvitationPanel } from "./BotInvitationPanel.tsx";
import { BotConfigurationPanel } from "./BotConfigurationPanel.tsx";
import { BotDataAccessSettings } from "./BotDataAccessSettings.tsx";
import { botApi, botTargetPath } from "../app/bot-client.ts";
import { writeClipboardText } from "../app/clipboard";

export type BotSettingsSection = "profile" | "invite" | "service";
const sections = [
  { id: "profile", title: "botProfile", icon: Settings2 },
  { id: "service", title: "botRunConfiguration", icon: Globe2 },
  { id: "invite", title: "shareWithFriends", icon: UserRoundPlus },
] as const;

const hostingNotes: Partial<Record<BotHostingStatus, InterfaceMessage>> = {
  local: "botHostingLocal",
  loopback: "botHostingLoopback",
  disabled: "botHostingDisabled",
  pending: "botHostingPending",
  legacy: "botHostingLegacy",
  unapproved: "botHostingUnapproved",
};

export function BotSettingsDialog({ projectId, bot, hosted, hostingStatus, initialSection, close, save, refreshBot, editSource, usage, conversationId }: {
  projectId: string; bot: BotCard; hosted?: boolean; initialSection: BotSettingsSection; close: () => void;
  hostingStatus?: BotHostingStatus;
  save: (patch: BotProfilePatch) => Promise<BotCard>;
  refreshBot: () => void;
  editSource?: (tab: AgentSettingsTab) => void;
  usage: { maximum: string; setMaximum: (value: string) => void; suggested: number };
  conversationId?: string;
}) {
  const text = useUiText();
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const external = bot.kind === "external";
  const canShare = !external && hosted;
  const hostingNote = hostingStatus && hostingNotes[hostingStatus];
  const openModel = editSource && (() => editSource("model"));
  const [requestedSection, setSection] = useState(initialSection);
  const [localVaultEnabled, setLocalVaultEnabled] = useState<boolean>();
  const section = requestedSection === "invite" && !canShare ? "profile" : requestedSection;
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    return () => element.close();
  }, []);
  return <dialog ref={dialog} className={`bot-settings-dialog bot-editor${external ? "" : " bot-editor-with-nav"}`} aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); close(); }}>
    <header className="bot-settings-header">
      <span className="bot-settings-symbol"><Bot size={21} aria-hidden="true" /></span>
      <div><h2 id={titleId}>{text("botSettings")}</h2><p className="bot-editor-identity"><span title={bot.name}>{bot.name}</span>
        <small>{external ? text("externalBot") : text("ownedBot")}</small></p></div>
      <button type="button" className="bot-settings-close" title={text("closeAction")} aria-label={text("closeAction")} onClick={close}>
        <X size={18} aria-hidden="true" />
      </button>
    </header>
    <div className="bot-editor-layout">
      {!external && <nav className="bot-settings-nav" aria-label={text("settingsCategories")}>
        {sections.filter(({ id }) => id !== "invite" || canShare).map(({ id, title, icon: Icon }) => <button key={id} type="button" aria-pressed={section === id}
          onClick={() => setSection(id)}><Icon size={15} aria-hidden="true" />{text(title)}</button>)}
      </nav>}
      <div className="bot-settings-body">
        <div hidden={!external && section !== "profile"}>
          <BotProfileSettings bot={bot} save={save} hosted={hosted} />
          {external && !bot.freeInvitation && <section className="bot-usage-settings" aria-label={text("botUsageSettings")}>
            <label className="bot-settings-field">{text("botRunAllowance")}
              <input type="number" min="1" max="1000000000000" step="1"
                value={usage.maximum} placeholder={String(usage.suggested)} onChange={event => usage.setMaximum(event.target.value)} />
            </label>
          </section>}
          {external && conversationId && <BotPushAddress key={conversationId} projectId={projectId} path={`${botTargetPath(bot)}/push-address/${conversationId}`} />}
          {!external && !canShare && hostingNote && <p role="status" className="bot-settings-host-note">{text(hostingNote)}</p>}
        </div>
        {canShare && section === "invite" && <BotInvitationPanel projectId={projectId} id={bot.id} openService={() => setSection("service")} openModel={openModel} />}
        {!external && section === "service" && <div className="bot-runtime-settings">
          <BotDataAccessSettings key={`${projectId}:${bot.id}`} projectId={projectId} id={bot.id}
            onSaved={policy => setLocalVaultEnabled(botInheritsLocalVault(policy))} />
          {hosted && <BotConfigurationPanel projectId={projectId} id={bot.id} localVaultEnabled={localVaultEnabled}
            refreshBot={refreshBot} openModel={openModel} />}
        </div>}
      </div>
    </div>
  </dialog>;
}

function BotPushAddress({ projectId, path }: { projectId: string; path: string }) {
  const text = useUiText();
  const [label, setLabel] = useState(""), [address, setAddress] = useState(""), [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);
  const [opened, setOpened] = useState(false);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "failed">("loading");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (!opened) return;
    const controller = new AbortController();
    void botApi<{ address: { id: string; label: string } | null }>(projectId, path, "GET", undefined, controller.signal)
      .then(({ address }) => {
        if (controller.signal.aborted) return;
        setAddress(address?.id ?? "");
        setLabel(address?.label ?? "");
        setLoadState("ready");
      })
      .catch(() => { if (!controller.signal.aborted) setLoadState("failed"); });
    return () => controller.abort();
  }, [opened, projectId, path, attempt]);
  const busy = loadState !== "ready" || saving;
  return <details className="bot-usage-settings" onToggle={event => { if (event.currentTarget.open) setOpened(true); }}>
    <summary>{text("botConversationInbox")}</summary>
    <p>{text("botInboxHint")}</p>
    {loadState === "loading" && <p role="status">{text("botInboxLoading")}</p>}
    {loadState === "failed" && <p role="status">{text("botInboxLoadFailed")}{" "}
      <button type="button" onClick={() => { setLoadState("loading"); retry(value => value + 1); }}>{text("retryLabel")}</button></p>}
    <form onSubmit={async event => {
      event.preventDefault();
      if (busy) return;
      setSaving(true); setNotice("");
      try { setAddress((await botApi<{ id: string }>(projectId, path, "PUT", { label })).id); }
      catch (error) { setNotice(error instanceof Error ? error.message : text("botInboxCreateFailed")); }
      finally { setSaving(false); }
    }}>
      <label className="bot-settings-field">{text("botInboxNote")}<input value={label} onChange={event => setLabel(event.target.value)}
        disabled={busy} required maxLength={120} placeholder={text("botInboxNoteExample")} /></label>
      {address && <label className="bot-settings-field">{text("botInboxAddress")}<input readOnly value={address} onFocus={event => event.target.select()} /></label>}
      <button type="submit" disabled={busy}>{address ? text("saveBotInboxNote") : text("createBotInboxAddress")}</button>{" "}
      {address && <button type="button" onClick={() => void writeClipboardText(address)
        .then(() => setNotice(text("botInboxAddressCopied"))).catch(() => setNotice(text("botInboxCopyManually")))}>{text("copyBotInboxAddress")}</button>}{" "}
      <button type="button" disabled={busy || !address} onClick={async () => {
        setSaving(true); setNotice("");
        try { await botApi(projectId, path, "DELETE"); setAddress(""); setNotice(text("botInboxRevoked")); }
        catch (error) { setNotice(error instanceof Error ? error.message : text("botInboxRevokeFailed")); }
        finally { setSaving(false); }
      }}>{text("revokeBotInboxAddress")}</button>
      {notice && <p role="status">{notice}</p>}
    </form>
  </details>;
}
