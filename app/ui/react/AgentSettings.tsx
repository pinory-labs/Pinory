import { useState } from "react";
import { observer } from "mobx-react-lite";
import type { WorkspaceView } from "../app/workspace-controller";
import { PromptSettings } from "./settings-components";
import "./agent-settings.css";

/** Agent preferences narrow project resources; they never grant new permissions. */
export const AgentSettings = observer(function AgentSettings({ v }: { v: WorkspaceView }) {
  const c = v.agentWorkspace, draft = c.draft;
  const [pending, setPending] = useState("");
  const [query, setQuery] = useState("");
  const busy = c.loading || c.saving || v.isSavingExecutionPolicy;
  const tabs = [{ id: "identity", label: "身份与职责" }, { id: "model", label: "模型" }, { id: "extensions", label: "可用扩展" }, { id: "rules", label: "公共规则" }] as const;
  const edit = (id: string) => { if (c.dirty) setPending(id); else void c.edit(id); };
  const packages = new Map<string, { id: string; name: string; kind: string; available: boolean; description?: string }>();
  for (const app of v.apps) packages.set(`app:${app.packageId}`, { id: `app:${app.packageId}`, name: app.packageName, kind: "应用", available: app.available && app.enabled, description: app.description });
  for (const plugin of v.extensionResources) if (plugin.pluginId) packages.set(`plugin:${plugin.pluginId}`, { id: `plugin:${plugin.pluginId}`, name: plugin.manifest?.name ?? plugin.name, kind: "插件", available: plugin.enabled, description: plugin.description });
  for (const skill of v.skills) if (!skill.ownerExtensionId) packages.set(`skill:${skill.name}`, { id: `skill:${skill.name}`, name: skill.name, kind: "Skill", available: !skill.disableModelInvocation, description: skill.description });
  const selected = new Set(draft?.extensions.mode === "select" ? draft.extensions.extensionIds : []);
  for (const id of selected) if (!packages.has(id)) packages.set(id, { id, name: id, kind: "未安装", available: false });
  const preference = draft?.model;
  const model = preference?.mode === "select" ? v.models.find(m => m.provider === preference.provider && m.modelId === preference.modelId) : undefined;
  return <section className="agent-settings" aria-label="Agent 设置">
    <div className="agent-settings-heading"><label>正在设置<select aria-label="正在设置的 Agent" value={draft?.id ?? c.activeId} disabled={busy || Boolean(pending)} onChange={event => edit(event.target.value)}>
      {c.agents.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
    </select></label><span>设置仅用于这位 Agent，项目文件仍共同使用。</span></div>
    {pending && <div className="agent-settings-pending" role="alert"><span>保存当前 Agent 的修改后再切换？</span>
      <button type="button" disabled={busy} onClick={() => { void c.save().then(saved => { if (saved) { void c.edit(pending); setPending(""); } }); }}>保存并切换</button>
      <button type="button" disabled={busy} onClick={() => { c.discard(); void c.edit(pending); setPending(""); }}>放弃修改</button>
      <button type="button" disabled={busy} onClick={() => setPending("")}>取消</button></div>}
    <nav className="agent-settings-tabs" aria-label="Agent 设置分类">{tabs.map(tab => <button key={tab.id} type="button" aria-current={c.settingsTab === tab.id ? "page" : undefined} onClick={() => { c.settingsTab = tab.id; }}>{tab.label}</button>)}</nav>
    {c.error && <p className="settings-save-error" role="alert">{c.error}</p>}
    {c.loading ? <p role="status">正在读取…</p> : c.settingsTab === "rules" ? <PromptSettings canEditGlobal={v.canEditGlobalSettings} busy={busy} controller={v.promptSettings} onReload={() => { void v.reloadPromptSettings(); }} /> : !draft ? <button type="button" onClick={() => { void c.edit(c.activeId); }}>重新读取</button> : <fieldset disabled={busy} className="agent-settings-fields">
      {c.settingsTab === "identity" && <>
        <label className="agent-settings-choice"><input type="checkbox" checked={draft.isDefault} disabled={draft.isDefault} onChange={event => { draft.isDefault = event.target.checked; }} /><span>项目默认 Agent<small>扩展未指定处理者时使用；已有业务会话仍保留原归属。</small></span></label>
        <label>名称<input value={draft.name} maxLength={100} onChange={event => { draft.name = event.target.value; }} /></label>
        <label>职责<input value={draft.description} maxLength={200} placeholder="简短说明负责什么" onChange={event => { draft.description = event.target.value; }} /></label>
        <label>补充指令<textarea rows={10} value={draft.instructions} maxLength={100000} placeholder="填写这位 Agent 的工作要求；公共规则会自动继承。" onChange={event => { draft.instructions = event.target.value; }} /></label>
        <p className="agent-settings-note">保存位置：<code>.pi/agents/{draft.id}/</code>。已有会话在下一轮应用修改。</p>
      </>}
      {c.settingsTab === "model" && <>
        <label className="agent-settings-choice"><input type="radio" name="agent-model" checked={draft.model.mode === "inherit"} onChange={() => { draft.model = { mode: "inherit" }; }} /><span>使用项目默认模型<small>随项目默认设置调整。</small></span></label>
        <label className="agent-settings-choice"><input type="radio" name="agent-model" checked={draft.model.mode === "select"} onChange={() => { const first = v.models[0]; if (first) draft.model = { mode: "select", provider: first.provider, modelId: first.modelId }; }} /><span>单独指定模型</span></label>
        {draft.model.mode === "select" && <>
          <label>模型<select aria-label="Agent 模型" value={model?.id ?? ""} onChange={event => { const m = v.models.find(item => item.id === event.target.value); if (m) draft.model = { mode: "select", provider: m.provider, modelId: m.modelId }; }}>
            {!model && <option value="">当前模型不可用，请重新选择</option>}{v.models.map(m => <option key={m.id} value={m.id}>{m.providerLabel} · {m.label}</option>)}
          </select></label>
          {model?.reasoning && <label>思考强度<select aria-label="Agent 思考强度" value={draft.model.thinking ?? ""} onChange={event => { if (draft.model.mode === "select") draft.model.thinking = event.target.value || undefined; }}><option value="">模型默认</option>{Object.entries(model.thinkingLevelMap).filter(([, value]) => value !== null).map(([id]) => <option key={id} value={id}>{({ off: "关闭", minimal: "最低", low: "低", medium: "中", high: "高", xhigh: "很高", max: "最高" } as Record<string, string>)[id]}</option>)}</select></label>}
        </>}
        {!v.models.length && <p className="agent-settings-note">请先在模型设置中配置可用模型。</p>}
      </>}
      {c.settingsTab === "extensions" && <>
        <label className="agent-settings-choice"><input type="radio" name="agent-extensions" checked={draft.extensions.mode === "inherit"} onChange={() => { draft.extensions = { mode: "inherit" }; }} /><span>使用项目已启用的扩展<small>新增或停用扩展时自动跟随。</small></span></label>
        <label className="agent-settings-choice"><input type="radio" name="agent-extensions" checked={draft.extensions.mode === "select"} onChange={() => { draft.extensions = { mode: "select", extensionIds: [] }; }} /><span>单独选择扩展<small>按应用、插件和独立 Skill 选择；包内工具与 Skill 一起生效。</small></span></label>
        {draft.extensions.mode === "select" && <><input type="search" aria-label="搜索可用扩展" placeholder="搜索扩展" value={query} onChange={event => setQuery(event.target.value)} />
          <div className="agent-extension-list">{[...packages.values()].filter(item => `${item.name} ${item.kind}`.toLowerCase().includes(query.toLowerCase())).map(item => <label key={item.id} className="agent-settings-choice"><input type="checkbox" checked={selected.has(item.id)} disabled={!item.available && !selected.has(item.id)} onChange={event => { if (draft.extensions.mode !== "select") return; const next = new Set(draft.extensions.extensionIds); if (event.target.checked) next.add(item.id); else next.delete(item.id); draft.extensions.extensionIds = [...next]; }} /><span>{item.name}<small>{item.kind}{!item.available ? " · 当前不可用" : ""}{item.description ? ` · ${item.description}` : ""}</small></span></label>)}</div></>}
        <p className="agent-settings-note">扩展选择只缩小可用能力，不会增加文件、网络或凭据权限。</p>
      </>}
    </fieldset>}
  </section>;
});
