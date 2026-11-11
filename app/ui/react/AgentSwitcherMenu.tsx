import { useState } from "react";
import { observer } from "mobx-react-lite";
import { Pencil, Plus, Trash2 } from "lucide-react";
import type { AgentWorkspaceController } from "../app/agent-workspace-controller.ts";
import "./agent-settings.css";

export const AgentSwitcherMenu = observer(function AgentSwitcherMenu({ controller }: {
  controller: AgentWorkspaceController;
}) {
  const [editing, setEditing] = useState<{ kind: "new" | "rename" | "remove"; id?: string } | null>(null);
  const [name, setName] = useState(""), [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const start = (kind: "new" | "rename" | "remove", id?: string) => {
    setEditing({ kind, id }); setName(controller.agents.find(agent => agent.id === id)?.name ?? ""); setDescription(""); setError("");
  };
  const cancel = () => { if (!busy) { setEditing(null); setError(""); } };
  const submit = async () => {
    if (!editing || busy) return;
    setBusy(true); setError("");
    try {
      if (editing.kind === "new") await controller.create(name.trim(), description.trim());
      else if (editing.kind === "rename") await controller.rename(editing.id!, name.trim());
      else await controller.remove(editing.id!);
      setEditing(null);
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { setBusy(false); }
  };
  return <div className="project-menu agent-switcher-menu" aria-label="切换 Agent">
    {editing ? <form className="project-custom-box" onSubmit={event => { event.preventDefault(); void submit(); }} onKeyDown={event => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); cancel(); }
    }}>
      <div className="agent-menu-heading">{editing.kind === "new" ? "新建 Agent" : editing.kind === "rename" ? "Agent 改名" : "删除 Agent？"}</div>
      {editing.kind === "remove" ? <p className="agent-menu-note">移除「{name}」，保留已有会话记录。</p> : <>
        <label className="agent-menu-label">名称<input autoFocus className="project-custom-input" value={name} maxLength={100} required disabled={busy} onChange={event => setName(event.target.value)} /></label>
        {editing.kind === "new" && <label className="agent-menu-label">职责<input className="project-custom-input" value={description} maxLength={200} required disabled={busy} onChange={event => setDescription(event.target.value)} /></label>}
      </>}
      {error && <p className="project-custom-error" role="alert">{error}</p>}
      <div className="project-custom-actions"><button type="submit" className={editing.kind === "remove" ? "danger" : "primary"} disabled={busy || editing.kind !== "remove" && (!name.trim() || editing.kind === "new" && !description.trim())}>{busy ? "处理中…" : editing.kind === "new" ? "创建" : editing.kind === "rename" ? "保存" : "确认删除"}</button><button type="button" disabled={busy} onClick={cancel}>取消</button></div>
    </form> : <>
      <div className="agent-switcher-list">{controller.agents.map(agent => <div className="project-menu-row" key={agent.id}>
        <button type="button" className={`project-menu-item${controller.activeId === agent.id ? " active" : ""}`} onClick={() => { void controller.select(agent.id); }}>
          <strong>{agent.name}</strong><span>{agent.description || "通用助手"}</span>
        </button>
        <button type="button" className="project-icon-action" aria-label={`改名 ${agent.name}`} title="改名" onClick={() => start("rename", agent.id)}><Pencil size={15} /></button>
        <button type="button" className="project-icon-action danger" aria-label={`删除 ${agent.name}`} title={controller.agents.length === 1 ? "请先创建另一位 Agent" : "删除"} disabled={controller.agents.length === 1} onClick={() => start("remove", agent.id)}><Trash2 size={15} /></button>
      </div>)}</div>
      <button type="button" className="project-menu-action with-divider" onClick={() => start("new")}><Plus size={14} /><span>新建 Agent</span></button>
    </>}
  </div>;
});
