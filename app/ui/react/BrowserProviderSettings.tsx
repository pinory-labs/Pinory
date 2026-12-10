import { useEffect, useState } from "react";
import { useUiText } from "../app/interface-messages";

type Choice = { id: string; binding: string };
type Settings = { selected: Choice | null; candidates: Array<Choice & { label: string; backend: boolean }> };

export function BrowserProviderSettings({ projectId }: { projectId: string }) {
  const text = useUiText(), url = "/api/browser-provider?" + new URLSearchParams({ projectId });
  const [settings, setSettings] = useState<Settings>(), [draft, setDraft] = useState("");
  const [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const apply = (value: Settings) => { setSettings(value); setDraft(value.selected?.binding ?? ""); };
  useEffect(() => {
    const controller = new AbortController();
    void fetch(url, { signal: controller.signal }).then(async response => {
      const data = await response.json(); if (!response.ok) throw new Error(data.error);
      if (!controller.signal.aborted) apply(data);
    }).catch(e => { if (!controller.signal.aborted) setError(String(e)); });
    return () => controller.abort();
  }, [url]);
  async function save() {
    const choice = settings?.candidates.find(item => item.binding === draft);
    setBusy(true); setError("");
    try {
      const response = await fetch(url, { method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ choice: choice ? { id: choice.id, binding: choice.binding } : null }) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error); apply(data);
    } catch (e) { setError(String(e)); } finally { setBusy(false); }
  }
  const current = settings?.selected;
  return <section className="file-association-settings">
    <header className="settings-content-heading"><h2><label htmlFor="browser-provider">{text("browserProvider")}</label></h2></header>
    <select id="browser-provider" disabled={!settings || busy} value={draft} onChange={e => setDraft(e.currentTarget.value)}>
      <option value="">{text("builtinBrowserProvider")}</option>
      {current && !settings?.candidates.some(x => x.binding === current.binding) &&
        <option value={current.binding} disabled>{text("unavailableAppName", { name: current.id })}</option>}
      {settings?.candidates.map(x => <option key={x.binding} value={x.binding}>{x.label} ({x.id}) · {text(x.backend ? "browserServiceProvider" : "browserPanelProvider")}</option>)}
    </select>{" "}
    <button type="button" disabled={!settings || busy || (current?.binding ?? "") === draft} onClick={() => void save()}>{text("switchBrowserProvider")}</button>
    {error && <p className="settings-save-error" role="alert">{error}</p>}
  </section>;
}
