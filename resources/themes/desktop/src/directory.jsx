import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Archive, Bot, Check, ChevronDown, ChevronRight, Folder, FolderPlus, Lock, MessageCircle,
  Pencil, Pin, PinOff, Plus, RefreshCw, RotateCcw, Trash2, UserRound, X } from "lucide-react";
import { sdk } from "@pinory/theme-ui";

function Action({ label, icon:Icon, onClick, danger }) {
  return <button className={danger?"danger":undefined} title={sdk.t(label)} aria-label={sdk.t(label)}
    type="button" onClick={onClick}><Icon/></button>;
}

function useEditing() {
  const [editing,edit]=useState(null);
  const [pending,wait]=useState(null);
  const [error,fail]=useState(false);
  const pendingOperation=useRef(null);
  useLayoutEffect(()=>sdk.subscribe((_,event)=>{
    const current=pendingOperation.current;
    if (event.type!=="operation" || !current || event.command!==current.command || event.id!==current.id) return;
    pendingOperation.current=null;
    wait(null);
    if (event.ok) edit(null);
    fail(!event.ok && !event.cancelled);
  }),[]);
  const run=(command,id,submit)=>{
    if (pendingOperation.current) return;
    fail(false);
    pendingOperation.current={command,id};
    wait(pendingOperation.current);
    if (!submit()) {
      pendingOperation.current=null;
      wait(null);
      fail(true);
    }
  };
  const start=item=>{ if (!pendingOperation.current) { edit(item); fail(false); } };
  return {editing,start,run,pending,feedback:error && <p role="alert">{sdk.t("operation-failed")}</p>};
}

function Editor({ state, command, submit, title, budget }) {
  const fields=useRef(null);
  const item=state.editing;
  const creating=command==="agent.create";
  const newItem=creating || command==="project.create";
  const nameLabel=sdk.t(newItem ? creating ? "assistant-name" : "project-name" : title);
  const save=()=>{
    const inputs=[...fields.current.querySelectorAll("input")];
    if (inputs.some(input=>!input.reportValidity())) return;
    const value=key=>inputs.find(input=>input.name===key)?.value.trim()??"";
    state.run(command,item.id,()=>submit(value("name"),value("description"),value("budget")));
  };
  return <div className="directory-editor" ref={fields} onKeyDown={e=>{
    if (e.key==="Enter" && e.target.tagName==="INPUT" && !e.nativeEvent.isComposing) { e.preventDefault(); save(); }
    if (e.key==="Escape") { e.preventDefault(); e.stopPropagation(); state.start(null); }
  }}>
    {budget ? <label>{sdk.t("budget")}<input type="number" name="budget" autoFocus min={budget.min} max={budget.max}/></label> :
      <label>{newItem && nameLabel}<input aria-label={nameLabel} autoFocus required={!item.kind || item.kind==="agent"}
        name="name" pattern={item.kind && item.kind!=="agent" ? undefined : ".*\\S.*"} defaultValue={item.name} onFocus={e=>e.currentTarget.select()} maxLength={command==="sessions.rename"?120:100}/></label>}
    {creating && <label>{sdk.t("role")}<input required pattern={".*\\S.*"} name="description" maxLength={200}/></label>}
    <div className="row-actions">
      <button type="button" onClick={save} disabled={!!state.pending} title={sdk.t("save")} aria-label={sdk.t("save")}><Check/></button>
      <Action icon={X} label="cancel" onClick={()=>state.start(null)}/>
    </div>
  </div>;
}

export function Directory({ page, projects }) {
  const state=useEditing();
  const {management,agents,system}=page.snapshot;
  const api=projects?sdk.projects:sdk.agents;
  const prefix=projects?"project":"agent";
  const create=projects?"new-project":"new-agent";
  return <>
    <div className="heading"><strong>{sdk.t(projects?"directory":"manage-agents")}</strong>
      <button type="button" disabled={!system.canRefresh} title={sdk.t("refresh-workspace")} aria-label={sdk.t("refresh-workspace")}
        aria-busy={system.refreshing} onClick={sdk.system.refresh}>{system.refreshed?<Check/>:<RefreshCw/>}</button>
      <Action icon={X} label="close" onClick={()=>page.dismissPicker()}/></div>
    {(projects?page.snapshot.projects:agents).map(item=>{
      const id=item.id;
      const remove=projects ? item.canRemove && "delete" : item.removal;
      if (state.editing?.id===id) {
        const bot=state.editing.bot;
        return <Editor key={id} state={state} title="rename" command={bot?"agent.bot":`${prefix}.rename`}
          budget={bot && management.botBudget}
          submit={(name,_,budget)=>bot?sdk.agents.createBot(id,budget?Number(budget):undefined):api.rename(id,name)}/>;
      }
      return <div key={id} className="directory-row">
        <button aria-pressed={item.active} title={item.name} onClick={()=>{
          if (!item.active || !projects) api.select(id);
          page.dismissPicker();
        }}>
          {projects?<Folder/>:item.kind==="agent"?<UserRound/>:<Bot/>}
          <span>{item.name}<small>{projects?sdk.t(item.mode==="host-unrestricted"?"local":"isolated"):item.description}</small></span>
        </button>
        <div className="row-actions">
          {item.canCreateBot && <Action icon={Bot} label="new-bot" onClick={()=>state.start({id,bot:true})}/>}
          {item.canRename && <Action icon={Pencil} label="rename" onClick={()=>state.start(item)}/>}
          {remove && <Action icon={remove==="archive"?Archive:Trash2} label={remove} danger
            onClick={()=>state.run(`${prefix}.remove`,id,()=>api.remove(id))}/>}
          {!projects && item.kind==="agent" && item.canRename && !remove &&
            <span className="protected-agent" title={sdk.t("last-agent")} aria-label={sdk.t("last-agent")} role="img"><Lock/></span>}
        </div>
      </div>;
    })}
    {!projects && management.archived.map(item=><button key={item.id} title={sdk.t("restore-bot")}
      onClick={()=>state.run("agent.restore",item.id,()=>sdk.agents.restore(item.id))}>
      <RotateCcw/><span>{item.name}</span>
    </button>)}
    {state.editing?.id==="" ? <Editor state={state} title={create} command={`${prefix}.create`}
      submit={(name,description)=>api.create(name,description)}/> :
      (projects?management.createProject:management.createAgent) && <>
        <button className="add" disabled={!!state.pending} onClick={()=>state.start({id:"",name:""})}><Plus/>{sdk.t(create)}</button>
        {projects && <button onClick={()=>state.run("project.folder","",sdk.projects.fromFolder)}>
          <FolderPlus/>{sdk.t("from-folder")}</button>}
      </>}
    {state.feedback}
    {!projects && management.botUnavailable && <p role="status">{sdk.t("bot-unavailable")}</p>}
  </>;
}

export function Conversations({ page, agent, directory, managing }) {
  const state=useEditing();
  const {picker,snapshot}=page;
  const dates=useMemo(()=>new Intl.DateTimeFormat(snapshot.language,{dateStyle:"short",timeStyle:"short"}),[snapshot.language]);
  const query=picker.query.trim();
  const owner=agent.id;
  if (picker.failed || directory?.query===query && directory.failed)
    return <button onClick={()=>picker.browse(picker.query)}><RotateCcw/>{sdk.t("retry")}</button>;
  if (!directory || directory.loading || directory.query!==query) return <p role="status">{sdk.t("loading")}</p>;
  const current=agent.active && !query && !directory.previous && !snapshot.sessions.some(s=>s.active);
  return <div className="session-items" data-managing={managing || undefined} aria-busy={!!picker.opening}>
    {directory.previous && <button disabled={directory.loadingMore} onClick={()=>sdk.sessions.previous()}>{sdk.t("show-newer")}</button>}
    {current && <button onClick={()=>page.currentChat()}><MessageCircle/><span>{sdk.t("current-conversation")}</span></button>}
    {!current && !directory.items.length && <p>{sdk.t(query?"no-session-results":"no-conversations")}</p>}
    {directory.items.map(row=>state.editing?.id===row.id ?
      <Editor key={row.id} title="rename" state={state} command="sessions.rename"
        submit={name=>sdk.sessions.rename(owner,row.id,name)}/> :
      <div key={row.id} className="directory-row">
        {row.collapsible && <Action icon={row.collapsed?ChevronRight:ChevronDown} label={row.collapsed?"expand":"collapse"}
          onClick={()=>sdk.sessions.collapse(owner,row.id)}/>}
        <button aria-pressed={row.active} title={row.name} disabled={!!picker.opening} onClick={()=>picker.open(row.id)}>
          {row.pinned?<Pin/>:<MessageCircle/>}
          <span>{row.name}<small>{Number.isFinite(Date.parse(row.time)) && dates.format(new Date(row.time))}
            {row.depth>0 && ` · ${sdk.t("branch")}`}</small></span>
        </button>
        <div className="row-actions">
          {row.canPin && <Action icon={row.pinned?PinOff:Pin} label={row.pinned?"unpin":"pin"}
            onClick={()=>state.run("sessions.pin",row.id,()=>sdk.sessions.pin(owner,row.id,!row.pinned))}/>}
          {row.canEdit && <>
            <Action icon={Pencil} label="rename" onClick={()=>state.start(row)}/>
            <Action icon={Trash2} label="delete" danger onClick={()=>state.run("sessions.remove",row.id,()=>sdk.sessions.remove(owner,row.id))}/>
          </>}
        </div>
      </div>)}
    {state.feedback}
    {directory.pinFailed && <p role="alert">{sdk.t("operation-failed")}</p>}
    {directory.more && <button disabled={directory.loadingMore} onClick={()=>sdk.sessions.more()}>{sdk.t("show-earlier")}</button>}
  </div>;
}
