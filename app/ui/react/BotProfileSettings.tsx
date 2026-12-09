import { useInterfaceLanguage } from "../app/interface-language";
import { useUiText } from "../app/interface-messages";
import { useId, useState, type FormEvent } from "react";
import { defaultBotOutputRetentionDays, maxBotOutputRetentionDays, defaultBotRetainedMiB,
  maxBotRetainedMiB, maxBotContextBudget, maxBotDescriptionLength, maxBotNameLength, minBotContextBudget,
  maxBotWorkBytes, maxBotWorkEntries, maxBotOutputBytes, maxBotOutputFiles, type BotCard, type BotProfilePatch } from "../../shared/bots.ts";

export function BotContextBudgetInput({ id, className, value, onChange, disabled }: {
  id?: string; className?: string; value: string; onChange: (value: string) => void; disabled?: boolean;
}) {
  const text = useUiText();
  return <input id={id} className={className} type="number" min={minBotContextBudget} max={maxBotContextBudget}
    step={1} placeholder={text("defaultValue")} value={value} disabled={disabled} onChange={event => onChange(event.target.value)} />;
}

export function BotProfileSettings({ bot, save, hosted }: {
  bot: BotCard; save: (patch: BotProfilePatch) => Promise<BotCard>; hosted?: boolean;
}) {
  const text = useUiText();
  const locale = useInterfaceLanguage();
  const external = bot.kind === "external";
  const fieldsId = useId();
  const [draft, setDraft] = useState<{
    name?: string; description?: string; budget?: string; retention?: string; retainedMiB?: string; restoreHistory?: true;
  }>({});
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState(""), [error, setError] = useState("");
  const profile = bot.draftProfile ?? bot;
  const currentBudget = profile.contextBudget?.toString() ?? "";
  const name = draft.name ?? profile.name, description = draft.description ?? profile.description, budget = draft.budget ?? currentBudget;
  const patch: BotProfilePatch = {};
  if (draft.name !== undefined && name.trim() !== profile.name.trim()) patch.name = name.trim();
  if (draft.description !== undefined && description.trim() !== profile.description.trim()) patch.description = description.trim();
  if (!external && draft.budget !== undefined && (budget ? Number(budget) : null) !== (profile.contextBudget ?? null))
    patch.contextBudget = budget ? Number(budget) : null;
  const retention = bot.outputRetentionDays ?? defaultBotOutputRetentionDays;
  if (!external && draft.retention !== undefined && Number(draft.retention) !== retention)
    patch.outputRetentionDays = Number(draft.retention);
  const retainedMiB = bot.retainedMiB ?? null;
  const limit = draft.retainedMiB ?? retainedMiB?.toString() ?? "";
  if (!external && draft.retainedMiB !== undefined && (limit ? Number(limit) : null) !== retainedMiB)
    patch.retainedMiB = limit ? Number(limit) : null;
  const historyDisabled = !external && bot.retainHistory === false;
  if (historyDisabled && draft.restoreHistory) patch.retainHistory = true;
  const dirty = Object.keys(patch).length > 0;
  const change = <Field extends keyof typeof draft>(field: Field, value: NonNullable<(typeof draft)[Field]>) => {
    setDraft(current => ({ ...current, [field]: value })); setNotice(""); setError("");
  };
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || !dirty) return;
    setBusy(true); setNotice(""); setError("");
    try {
      await save(patch);
      setDraft({});
      setNotice(text("saved"));
    } catch (failure) { setError(failure instanceof Error ? failure.message : text("saveFailed")); }
    finally { setBusy(false); }
  };
  return <form className="bot-profile-form" onSubmit={event => void submit(event)}>
    <div className="bot-profile-group">
      <header className="bot-profile-heading">{(!hosted || external) && <h3>{text("botProfile")}</h3>}
        <p>{external ? text("botLocalAliasHint")
          : hosted ? text("botHostedProfileHint")
            : text("botLocalProfileHint")}</p></header>
      <div className="bot-settings-field">
        <label htmlFor={`${fieldsId}-name`}>{text("agentName")}</label>
        <input id={`${fieldsId}-name`} value={name} maxLength={maxBotNameLength} disabled={busy}
          placeholder={text("botNamePlaceholder")} onChange={event => change("name", event.target.value)} />
      </div>
      <div className="bot-settings-field">
        <label htmlFor={`${fieldsId}-duty`}>{text("agentRole")}</label>
        <textarea id={`${fieldsId}-duty`} value={description} maxLength={maxBotDescriptionLength} rows={3}
          placeholder={text("botRolePlaceholder")} disabled={busy} onChange={event => change("description", event.target.value)} />
      </div>
    </div>
    {!external && <div className="bot-profile-group bot-profile-runtime">
      <header className="bot-profile-heading"><h3>{text("botConversationsAndFiles")}</h3></header>
      <div className="bot-profile-numbers">
        <div className="bot-settings-field">
          <label htmlFor={`${fieldsId}-context-budget`}>{text("botContextBudget")}</label>
          <BotContextBudgetInput id={`${fieldsId}-context-budget`} value={budget}
            onChange={value => change("budget", value)} disabled={busy} />
        </div>
        <div className="bot-settings-field">
          <label htmlFor={`${fieldsId}-retention`}>{text("botFileRetentionDays")}</label>
          <input id={`${fieldsId}-retention`} type="number" min="1" max={maxBotOutputRetentionDays} step="1" required
            value={draft.retention ?? retention} disabled={busy} aria-describedby={`${fieldsId}-retention-help`}
            onChange={event => change("retention", event.target.value)} />
        </div>
        <div className="bot-settings-field">
          <label htmlFor={`${fieldsId}-storage-cap`}>{text("botStorageLimit")}</label>
          <input id={`${fieldsId}-storage-cap`} type="number" min="1" max={maxBotRetainedMiB} step="1"
            placeholder={text("botDefaultStorage", { v1: defaultBotRetainedMiB })} value={limit} disabled={busy}
            aria-describedby={`${fieldsId}-storage-cap-help`} onChange={event => change("retainedMiB", event.target.value)} />
        </div>
      </div>
      <div className="bot-profile-notes">
        <p id={`${fieldsId}-retention-help`} className="bot-settings-hint">
          {text("botRetentionRange", { max: maxBotOutputRetentionDays })}
        </p>
        <p id={`${fieldsId}-storage-cap-help`} className="bot-settings-hint">
          {text("botSharedStorageHint")}{!historyDisabled && text("botAttachmentHistoryHint")}
        </p>
        <p className="bot-settings-hint">{text("botWorkspacePerConversationLimits", { workMiB: maxBotWorkBytes / 1024 ** 2, workEntries: maxBotWorkEntries.toLocaleString(locale), outputMiB: maxBotOutputBytes / 1024 ** 2, outputFiles: maxBotOutputFiles })}</p>
      </div>
      {historyDisabled && <div className="bot-profile-history-status">
        <p className="bot-settings-hint" role="status">{draft.restoreHistory ? text("botAttachmentHistoryWillResume") : text("botAttachmentHistoryOff")}</p>
        {!draft.restoreHistory && <button type="button" disabled={busy} onClick={() => change("restoreHistory", true)}>{text("resumeBotAttachmentStorage")}</button>}
      </div>}
    </div>}
    <footer className="bot-settings-actions">
      <div>{notice && <span role="status">{notice}</span>}{error && <span role="alert">{error}</span>}</div>
      <button className="bot-settings-primary" type="submit" disabled={busy || !dirty}>{busy ? text("savingSettingsLabel") : text("saveAction")}</button>
    </footer>
  </form>;
}
