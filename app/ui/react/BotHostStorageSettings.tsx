import { useUiText, currentInterfaceText } from "../app/interface-messages";
import { useEffect, useState, type FormEvent } from "react";
import { maxBotHostStorage, type BotHostStorageSettings } from "../../shared/bots.ts";

const path = "/api/bots/host-storage";
const fields = [
  ["retentionDays", "botAttachmentRetentionDays", 1],
  ["totalMiB", "allBotsStorageLimit", 1],
] as const;
type Draft = Record<keyof BotHostStorageSettings, string>;
const toDraft = (value: BotHostStorageSettings) => ({
  retentionDays: String(value.retentionDays), totalMiB: String(value.totalMiB),
});
async function settingsRequest(options: RequestInit = {}): Promise<BotHostStorageSettings> {
  const response = await fetch(path, options);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error ?? currentInterfaceText()("botHostStorageLoadFailed"));
  return body;
}

export function BotHostStorageSettings() {
  const text = useUiText();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Draft>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void settingsRequest({ signal: controller.signal }).then(value => setDraft(toDraft(value))).catch(error => {
      if (!controller.signal.aborted) setNotice({ text: error.message, error: true });
    });
    return () => controller.abort();
  }, [open]);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || busy) return;
    setBusy(true); setNotice(undefined);
    try {
      setDraft(toDraft(await settingsRequest({
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(Object.fromEntries(fields.map(([key]) => [key, Number(draft[key])]))),
      })));
      setNotice({ text: text("saved") });
    } catch (error) {
      setNotice({ text: error instanceof Error ? error.message : text("saveFailed"), error: true });
    } finally { setBusy(false); }
  }
  return <details className="runner-setup" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{text("botHostStorage")}</summary>
    <form className="runner-setup-body" onSubmit={event => void save(event)}>
      <p>{text("botHostStorageHint")}</p>
      {draft && fields.map(([key, label, min]) => <label key={key} className="field-line wide-field">{text(label)}
        <input type="number" min={min} max={maxBotHostStorage[key]} step={1} required value={draft[key]} disabled={busy}
          onChange={event => { setDraft({ ...draft, [key]: event.target.value }); setNotice(undefined); }} />
      </label>)}
      {draft && <button type="submit" className="primary" disabled={busy}>{busy ? text("savingBotHostStorage") : text("saveAction")}</button>}
      {notice && <p role={notice.error ? "alert" : "status"} className={`runner-result${notice.error ? " error" : ""}`}>{notice.text}</p>}
    </form>
  </details>;
}
