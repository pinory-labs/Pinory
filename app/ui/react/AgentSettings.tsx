import { useUiText } from "../app/interface-messages";
import { useState } from "react";
import { observer } from "mobx-react-lite";
import type { WorkspaceView } from "../app/workspace-controller";
import { PromptSettings } from "./settings-components";
import "./agent-settings.css";

/** Agent preferences narrow project resources; they never grant new permissions. */
export const AgentSettings = observer(function AgentSettings({ v }: { v: WorkspaceView }) {
  const text = useUiText();
  const c = v.agentWorkspace, draft = c.draft;
  const [pending, setPending] = useState("");
  const [query, setQuery] = useState("");
  const busy = c.loading || c.saving || v.isSavingExecutionPolicy;
  const tabs = [{ id: "identity", label: text("agentIdentityAndRole") }, { id: "model", label: text("models") }, { id: "extensions", label: text("agentAvailableExtensions") }, { id: "rules", label: text("agentSharedRules") }] as const;
  const edit = (id: string) => { if (c.dirty) setPending(id); else void c.edit(id); };
  const packages = new Map<string, { id: string; name: string; kind: string; available: boolean; description?: string }>();
  for (const app of v.apps) packages.set(`app:${app.packageId}`, { id: `app:${app.packageId}`, name: app.packageName, kind: text("apps"), available: app.available && app.enabled, description: app.description });
  for (const plugin of v.extensionResources) if (plugin.pluginId) packages.set(`plugin:${plugin.pluginId}`, { id: `plugin:${plugin.pluginId}`, name: plugin.manifest?.name ?? plugin.name, kind: text("plugins"), available: plugin.enabled, description: plugin.description });
  for (const skill of v.skills) if (!skill.ownerExtensionId) packages.set(`skill:${skill.name}`, { id: `skill:${skill.name}`, name: skill.name, kind: "Skill", available: !skill.disableModelInvocation, description: skill.description });
  const selected = new Set(draft?.extensions.mode === "select" ? draft.extensions.extensionIds : []);
  for (const id of selected) if (!packages.has(id)) packages.set(id, { id, name: id, kind: text("agentExtensionNotInstalled"), available: false });
  const preference = draft?.model;
  const model = preference?.mode === "select" ? v.models.find(m => m.provider === preference.provider && m.modelId === preference.modelId) : undefined;
  return <section className="agent-settings" aria-label={text("agentSettingsRegion")}>
    <div className="agent-settings-heading"><label>{text("editingAgent")}<select aria-label={text("chooseAgentToEdit")} value={draft?.id ?? c.activeId} disabled={busy || Boolean(pending)} onChange={event => edit(event.target.value)}>
      {c.agents.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
    </select></label><span>{text("agentSettingsScope")}</span></div>
    {pending && <div className="agent-settings-pending" role="alert"><span>{text("confirmSaveAgentBeforeSwitch")}</span>
      <button type="button" disabled={busy} onClick={() => { void c.save().then(saved => { if (saved) { void c.edit(pending); setPending(""); } }); }}>{text("saveAndSwitchAgent")}</button>
      <button type="button" disabled={busy} onClick={() => { c.discard(); void c.edit(pending); setPending(""); }}>{text("discardChanges")}</button>
      <button type="button" disabled={busy} onClick={() => setPending("")}>{text("cancel")}</button></div>}
    <nav className="agent-settings-tabs" aria-label={text("agentSettingsTabs")}>{tabs.map(tab => <button key={tab.id} type="button" aria-current={c.settingsTab === tab.id ? "page" : undefined} onClick={() => { c.settingsTab = tab.id; }}>{tab.label}</button>)}</nav>
    {c.error && <p className="settings-save-error" role="alert">{c.error}</p>}
    {c.loading ? <p role="status">{text("reading")}</p> : c.settingsTab === "rules" ? <PromptSettings canEditGlobal={v.canEditGlobalSettings} busy={busy} controller={v.promptSettings} onReload={() => { void v.reloadPromptSettings(); }} /> : !draft ? <button type="button" onClick={() => { void c.edit(c.activeId); }}>{text("reloadAgent")}</button> : <fieldset disabled={busy} className="agent-settings-fields">
      {c.settingsTab === "identity" && <>
        <label className="agent-settings-choice"><input type="checkbox" checked={draft.isDefault} disabled={draft.isDefault} onChange={event => { draft.isDefault = event.target.checked; }} /><span>{text("projectDefaultAgent")}<small>{text("projectDefaultAgentHint")}</small></span></label>
        <label>{text("agentName")}<input value={draft.name} maxLength={100} onChange={event => { draft.name = event.target.value; }} /></label>
        <label>{text("agentRole")}<input value={draft.description} maxLength={200} placeholder={text("agentRoleHint")} onChange={event => { draft.description = event.target.value; }} /></label>
        <label>{text("agentExtraInstructions")}<textarea rows={10} value={draft.instructions} maxLength={100000} placeholder={text("agentExtraInstructionsHint")} onChange={event => { draft.instructions = event.target.value; }} /></label>
        <p className="agent-settings-note">{text("agentSavedIn", { path: `.pi/agents/${draft.id}/` })}</p>
      </>}
      {c.settingsTab === "model" && <>
        <label className="agent-settings-choice"><input type="radio" name="agent-model" checked={draft.model.mode === "inherit"} onChange={() => { draft.model = { mode: "inherit" }; }} /><span>{text("agentUsesProjectModel")}<small>{v.projectDefaultModel
          ? text("agentCurrentModel", { v1: v.projectDefaultModel.providerLabel, v2: v.projectDefaultModel.label }) : text("agentFollowsModelSetting")}</small></span></label>
        <label className="agent-settings-choice"><input type="radio" name="agent-model" checked={draft.model.mode === "select"} onChange={() => { const first = v.models[0]; if (first) draft.model = { mode: "select", provider: first.provider, modelId: first.modelId }; }} /><span>{text("agentChooseOwnModel")}</span></label>
        {draft.model.mode === "select" && <>
          <label>{text("models")}<select aria-label={text("agentModel")} value={model?.id ?? ""} onChange={event => { const m = v.models.find(item => item.id === event.target.value); if (m) draft.model = { mode: "select", provider: m.provider, modelId: m.modelId }; }}>
            {!model && <option value="">{text("agentModelUnavailable")}</option>}{v.models.map(m => <option key={m.id} value={m.id}>{m.providerLabel} · {m.label}</option>)}
          </select></label>
          {model?.reasoning && <label>{text("thinkingLevel")}<select aria-label={text("agentThinkingLevel")} value={draft.model.thinking ?? ""} onChange={event => { if (draft.model.mode === "select") draft.model.thinking = event.target.value || undefined; }}><option value="">{text("modelDefault")}</option>{Object.entries(model.thinkingLevelMap).filter(([, value]) => value !== null).map(([id]) => <option key={id} value={id}>{({ off: text("closeAction"), minimal: text("thinkingMinimal"), low: text("thinkingLow"), medium: text("thinkingMedium"), high: text("thinkingHigh"), xhigh: text("thinkingVeryHigh"), max: text("thinkingMaximum") } as Record<string, string>)[id]}</option>)}</select></label>}
        </>}
        {!v.models.length && <p className="agent-settings-note">{text("chooseAvailableModelFirst")}</p>}
      </>}
      {c.settingsTab === "extensions" && <>
        <label className="agent-settings-choice"><input type="radio" name="agent-extensions" checked={draft.extensions.mode === "inherit"} onChange={() => { draft.extensions = { mode: "inherit" }; }} /><span>{text("agentUsesProjectExtensions")}<small>{text("agentFollowsProjectExtensions")}</small></span></label>
        <label className="agent-settings-choice"><input type="radio" name="agent-extensions" checked={draft.extensions.mode === "select"} onChange={() => { draft.extensions = { mode: "select", extensionIds: [] }; }} /><span>{text("agentChooseExtensions")}<small>{text("agentChooseExtensionsHint")}</small></span></label>
        {draft.extensions.mode === "select" && <><input type="search" aria-label={text("searchAvailableExtensions")} placeholder={text("searchExtensions")} value={query} onChange={event => setQuery(event.target.value)} />
          <div className="agent-extension-list">{[...packages.values()].filter(item => `${item.name} ${item.kind}`.toLowerCase().includes(query.toLowerCase())).map(item => <label key={item.id} className="agent-settings-choice"><input type="checkbox" checked={selected.has(item.id)} disabled={!item.available && !selected.has(item.id)} onChange={event => { if (draft.extensions.mode !== "select") return; const next = new Set(draft.extensions.extensionIds); if (event.target.checked) next.add(item.id); else next.delete(item.id); draft.extensions.extensionIds = [...next]; }} /><span>{item.name}<small>{item.kind}{!item.available ? ` · ${text("agentExtensionUnavailable")}` : ""}{item.description ? ` · ${item.description}` : ""}</small></span></label>)}</div></>}
        <p className="agent-settings-note">{text("agentExtensionPermissionsHint")}</p>
      </>}
    </fieldset>}
  </section>;
});
