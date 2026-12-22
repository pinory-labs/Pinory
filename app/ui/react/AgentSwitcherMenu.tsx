import { useUiText } from "../app/interface-messages";
import { useState } from "react";
import { observer } from "mobx-react-lite";
import { Archive, Bot, Pencil, Plus, Trash2 } from "lucide-react";
import type { AgentWorkspaceController } from "../app/agent-workspace-controller.ts";
import type { BotCard } from "../../shared/bots.ts";
import { botPickerKey, type AgentPickerEntry } from "../app/agent-picker-entries.ts";
import type { BotDirectory } from "./useBotDirectory.ts";
import { BotContextBudgetInput } from "./BotProfileSettings.tsx";
import "./agent-settings.css";

type MenuEditor = { kind: "new" | "rename" | "remove" | "bot" | "rename-bot" | "remove-bot"; id?: string; bot?: BotCard };

export const AgentSwitcherMenu = observer(function AgentSwitcherMenu({ controller, entries, directory, openBot, openAgent, activeKey, removeEntry }: {
  controller: AgentWorkspaceController;
  entries: readonly AgentPickerEntry[];
  directory?: BotDirectory;
  openBot?: (bot: BotCard) => void;
  openAgent?: () => void;
  activeKey: string;
  removeEntry: (entry: AgentPickerEntry) => Promise<boolean>;
}) {
  const text = useUiText();
  const [editing, setEditing] = useState<MenuEditor | null>(null);
  const [name, setName] = useState(""), [description, setDescription] = useState("");
  const [budget, setBudget] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const bots = directory?.own ?? [];
  const archived = [...bots, ...(directory?.external ?? [])].filter(bot => !bot.shortcut);
  const removal = editing?.kind === "remove-bot" ? editing.bot : undefined;
  const archiveHosted = Boolean(removal?.kind === "own" && removal.hosted);
  const project = controller.projectId, botEnabled = directory?.canCreate && !!openBot;
  const botSources = controller.agents.filter(agent => !bots.some(bot => bot.agentId === agent.id));
  const botSource = editing?.kind === "bot" ? botSources.find(agent => agent.id === editing.id) : undefined;
  const createBot = async (agentId: string, contextBudget?: number) => {
    if (busy || !directory) return;
    setBusy(true); setError("");
    try {
      const bot = await directory.create(agentId, contextBudget);
      if (controller.projectId !== project) return;
      openBot?.(bot);
    } catch (failure) { setError(failure instanceof Error ? failure.message : text("editBotFailed")); }
    finally { setBusy(false); }
  };
  const start = (kind: MenuEditor["kind"], id?: string, bot?: BotCard) => {
    setEditing({ kind, id, bot }); setName(bot?.name ?? controller.agents.find(agent => agent.id === id)?.name ?? ""); setDescription(""); setBudget(""); setError("");
  };
  const cancel = () => { if (!busy) { setEditing(null); setError(""); } };
  const submit = async () => {
    if (!editing || busy) return;
    setBusy(true); setError("");
    try {
      if (editing.kind === "new") await controller.create(name.trim(), description.trim());
      else if (editing.kind === "rename") await controller.rename(editing.id!, name.trim());
      else if (editing.kind === "rename-bot" && editing.bot) await directory?.rename(editing.bot, name.trim());
      else if (editing.kind === "remove-bot" || editing.kind === "remove") {
        const target = entries.find(item => editing.bot ? item.key === botPickerKey(editing.bot) : item.agent?.id === editing.id);
        if (target && target.bot?.hosted === editing.bot?.hosted && target.bot?.state === editing.bot?.state) await removeEntry(target);
      }
      setEditing(null);
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { setBusy(false); }
  };
  return <div className="project-menu agent-switcher-menu" aria-label={text("switchAgent")}>
    {editing ? <form className="project-custom-box" onSubmit={event => {
      event.preventDefault();
      if (editing.kind !== "bot") void submit();
      else if (botEnabled && directory?.ownLoaded && botSource) void createBot(botSource.id, budget ? Number(budget) : undefined);
    }} onKeyDown={event => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); cancel(); }
    }}>
      <div className="agent-menu-heading">{editing.kind === "bot" ? text("createBot") : editing.kind === "new" ? text("newAgent") :
        editing.kind === "rename-bot" ? text("renameBot") : editing.kind === "rename" ? text("renameAgent")
          : removal ? archiveHosted ? text("archiveBotConfirm") : removal.kind === "external" ? text("removeExternalBotConfirm") : text("deleteBotConfirm") : text("deleteAgentConfirm")}</div>
      {editing.kind === "bot" ? <>
        <label className="agent-menu-label">{text("sourceAgent")}<select autoFocus className="project-custom-input" value={botSource?.id ?? ""}
          required disabled={busy} onChange={event => setEditing({ kind: "bot", id: event.target.value })}>
          {!botSource && <option value="" disabled>{text("chooseAgent")}</option>}
          {botSources.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
        </select></label>
        <label className="agent-menu-label">{text("botContextBudget")}
          <BotContextBudgetInput className="project-custom-input" value={budget} onChange={setBudget} disabled={busy} />
        </label>
        <p className="agent-menu-note">{text("botAuthorDataAfterCreate")}</p>
      </> : editing.kind === "remove" ? <p className="agent-menu-note">{text("removeNamedAgentHint", { name })}</p>
        : removal ? <p className="agent-menu-note">{archiveHosted
          ? text("archiveNamedBotHint", { v1: name })
          : removal.kind === "external" && removal.state === "retired" ? text("removeRetiredBotHint")
          : removal.kind === "external" ? text("hideNamedBotHint", { v1: name })
            : text("deleteNamedBotHint", { v1: name })}</p> : <>
        <label className="agent-menu-label">{text("agentName")}<input autoFocus className="project-custom-input" value={name} maxLength={100}
          required={editing.kind !== "rename-bot"} disabled={busy} onChange={event => setName(event.target.value)} /></label>
        {editing.kind === "rename-bot" && <p className="agent-menu-note">{text("localBotNameHint")}</p>}
        {editing.kind === "new" && <label className="agent-menu-label">{text("agentRole")}<input className="project-custom-input" value={description} maxLength={200} required disabled={busy} onChange={event => setDescription(event.target.value)} /></label>}
      </>}
      {error && <p className="project-custom-error" role="alert">{error}</p>}
      <div className="project-custom-actions"><button type="submit" className={editing.kind === "remove" || removal ? "danger" : "primary"}
        disabled={busy || (editing.kind === "bot" ? !botSource || !botEnabled || !directory?.ownLoaded
          : (editing.kind === "new" || editing.kind === "rename") && (!name.trim() || editing.kind === "new" && !description.trim()))}>
        {busy ? text("workingApproval") : editing.kind === "bot" ? text("createOwnedBot")
          : editing.kind === "new" ? text("createAction") : editing.kind === "remove" ? text("confirmDelete")
            : removal ? archiveHosted ? text("confirmArchive") : removal.kind === "external" ? text("confirmRemove") : text("confirmDelete") : text("saveAction")}
      </button><button type="button" disabled={busy} onClick={cancel}>{text("cancel")}</button></div>
    </form> : <>
      <div className="agent-switcher-list">{entries.map(entry => {
        const { agent, bot } = entry, badge = bot && text(bot.state === "retired" ? "botRetiredLabel" : bot.kind === "external" ? "externalBot" : "ownedBot");
        return <div className="project-menu-row" key={entry.key}>
          <button type="button" aria-label={bot ? `${entry.name} ${badge}` : undefined}
            className={`project-menu-item${activeKey === entry.key ? " active" : ""}`} onClick={() => {
              if (bot) openBot?.(bot);
              else { openAgent?.(); void controller.select(agent.id); }
            }}>
            <strong className="agent-menu-entry-name"><span>{entry.name}</span>{bot && <i className="agent-menu-bot-badge" title={badge} aria-hidden="true">
              <Bot size={12} />{bot.state === "retired" ? badge : bot.invitationPending ? text("invitationLabel") : bot.kind === "external" ? text("externalLabel") : text("personalLabel")}</i>}</strong>
            <span>{entry.description}</span>
          </button>
          <button type="button" className="project-icon-action" aria-label={text("renameNamedItem", { v1: entry.name })} title={text("rename")}
            onClick={() => start(bot ? "rename-bot" : "rename", agent?.id, bot)}><Pencil size={15} /></button>
          {agent && <button type="button" className="project-icon-action danger" aria-label={text("deleteNamedItem", { v1: entry.name })}
            title={controller.agents.length === 1 ? text("createAnotherAgentFirst") : text("delete")}
            disabled={controller.agents.length === 1} onClick={() => start("remove", agent.id)}><Trash2 size={15} /></button>}
          {bot && <button className="project-icon-action danger" type="button" disabled={busy}
            aria-label={`${bot.kind === "own" && bot.hosted ? text("archiveAction") : bot.kind === "external" ? text("remove") : text("delete")} ${bot.name}`}
            title={bot.kind === "own" && bot.hosted ? text("archiveAction") : bot.kind === "external" ? text("remove") : text("delete")}
            onClick={() => start("remove-bot", undefined, bot)}>{bot.kind === "own" && bot.hosted ? <Archive size={15} /> : <Trash2 size={15} />}</button>}
        </div>;
      })}</div>
      {error && <p className="project-custom-error" role="alert">{error}</p>}
      {directory?.errors.map(message => <p key={message} className="project-custom-error" role="status">{message}</p>)}
      <button type="button" className="project-menu-action with-divider" onClick={() => start("new")}><Plus size={14} /><span>{text("newAgent")}</span></button>
      {directory?.hostingEnabled && openBot && <button type="button" className="project-menu-action" disabled={!botEnabled || busy || !directory.ownLoaded || !botSources.length}
        title={directory.creationIssue ?? (directory.ownLoaded && !botSources.length ? text("allAgentsHaveBots") : undefined)}
        onClick={() => start("bot", (botSources.find(agent => agent.id === controller.activeId) ?? botSources[0])?.id)}>
        <Bot size={14} /><span>{text("createBot")}</span>
      </button>}
      {directory?.creationIssue && <p className="agent-menu-note">{directory.creationIssue}</p>}
      {archived.length > 0 && <details className="bot-archived-entries">
        <summary>{text("archivedAndRemovedBots", { count: archived.length })}</summary>
        {archived.map(bot => <div className="project-menu-row" key={botPickerKey(bot)}>
          <span className="project-menu-item"><strong>{bot.name}</strong></span>
          <button type="button" className="project-menu-action" disabled={busy} onClick={async () => {
            setBusy(true); setError("");
            try { const restored = await directory?.restore(bot); if (restored) openBot?.(restored); }
            catch (failure) { setError(failure instanceof Error ? failure.message : text("restoreBotFailed")); }
            finally { setBusy(false); }
          }}>{text("resumeAction")}</button>
        </div>)}
      </details>}
    </>}
  </div>;
});
