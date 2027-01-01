import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { AppWindow, ChevronsUpDown, CircleAlert, Ellipsis, Folder, History, LayoutGrid,
  MessageCircle, Monitor, PanelRight, Pin, PinOff, Plus, Search, Settings, ShieldCheck, UsersRound, X } from "lucide-react";
import { AppIcon, ProjectProcessManagerControl, sdk } from "@pinory/theme-ui";
import { Desktop, Window, Auxiliary } from "./windows.jsx";
import { Shortcuts } from "./shortcuts.jsx";
import { Phone } from "./phone.jsx";
import { Directory, Conversations } from "./directory.jsx";
import "./theme.css";
import "@pinory/theme-ui/style.css";

function Picker({ page, id, name, children, focus=true, onPointerEnter, onPointerLeave }) {
  const panel=useRef(null);
  useLayoutEffect(()=>{
    const trigger=document.querySelector(`#agents [aria-controls="${id}"][aria-expanded="true"]`);
    const dismiss=event=>{
      if (event.type==="keydown") {
        if (event.key!=="Escape" || event.defaultPrevented) return;
        trigger?.focus({preventScroll:true});
      } else if (event.target.closest("#agents") || panel.current.contains(event.target)) return;
      page.menu(false);
    };
    if (focus) panel.current.focus({preventScroll:true});
    const events=["keydown","pointerdown","focusin"];
    for (const type of events) document.addEventListener(type,dismiss);
    return ()=>{ for (const type of events) document.removeEventListener(type,dismiss); };
  },[page,id,focus]);
  return <aside id={id} ref={panel} tabIndex={-1} className="widget picker" aria-label={name}
    data-pinory-cover="" data-pinory-layer="810" onPointerEnter={onPointerEnter} onPointerLeave={onPointerLeave}>{children}</aside>;
}

function ListHeading({ label, name, expanded, toggle, children }) {
  return <div className="list-heading">
    <strong>{label}</strong>
    {children}
    <button className="manage" title={name} aria-label={name} aria-expanded={expanded} onClick={toggle}>
      <Ellipsis/>
    </button>
  </div>;
}

function AgentSessions({ page, agent, onPointerEnter, onPointerLeave }) {
  const [managing,manage]=useState(false);
  const {picker}=page;
  const result=page.snapshot.directory;
  const directory=result?.owner===agent.id ? result : undefined;
  return <Picker page={page} id="sessions" name={sdk.t("conversation-list")} focus={picker.focus}
    onPointerEnter={onPointerEnter} onPointerLeave={onPointerLeave}>
    <div className="heading">
      <strong title={agent.name}>{agent.name}</strong>
      <button className="new" disabled={!directory || !!picker.opening} onClick={()=>picker.open()}>
        <Plus/><span>{sdk.t("new-chat")}</span>
      </button>
      <button title={sdk.t("close-conversations")} onClick={()=>page.dismissPicker()}><X/></button>
    </div>
    <ListHeading label={sdk.t("conversations")} name={sdk.t("manage-sessions")} expanded={managing} toggle={()=>manage(!managing)}>
      <label><Search/><input type="search" value={picker.query} maxLength={200}
        placeholder={sdk.t("filter-sessions")} aria-label={sdk.t("filter-sessions")}
        onChange={e=>picker.browse(e.target.value)}/></label>
    </ListHeading>
    {picker.openFailed && <p role="alert">{sdk.t("operation-failed")}</p>}
    <Conversations key={directory?.page} page={page} agent={agent} directory={directory} managing={managing}/>
  </Picker>;
}

function Home({ page }) {
  const {projects,agents,management,system}=page.snapshot;
  const project=projects.find(item=>item.active);
  const selected=agents.find(agent=>agent.id===page.picker?.owner);
  const showProjectPicker=system?.localPicker && (projects.some(item=>item.selectable) || management?.createProject);
  const showManagement=management && (management.createAgent || management.archived.length>0 ||
    agents.some(agent=>agent.canRename || agent.canCreateBot || agent.removal));
  const projectLabel=<><Folder/><span>{project?.name ?? sdk.t("directory")}</span></>;
  return <>
    <aside id="agents" className="widget" aria-label={sdk.t("agents-and-bots")}
      onPointerEnter={()=>page.keepSessionPickerOpen()} onPointerLeave={()=>page.scheduleSessionPickerClose()}>
      <div className="workspace-heading">
        {showProjectPicker
          ? <button className="heading" aria-label={sdk.t("switch-project")} title={sdk.t("switch-project")}
              aria-controls="projects" aria-expanded={!!page.projects} onClick={()=>page.pickProject()}>
              {projectLabel}<ChevronsUpDown/>
            </button>
          : <div className="heading">{projectLabel}</div>}
        {showManagement && <button className="agent-manager" type="button" aria-controls="assistants" aria-expanded={!!page.managing}
          aria-label={sdk.t("manage-agents")} title={sdk.t("manage-agents")} onClick={()=>page.manageAgents()}>
          <UsersRound/>
        </button>}
      </div>
      <div className="people-heading">
        <strong>{sdk.t("assistants")}</strong>
        <span>{agents.length}</span>
      </div>
      <div className="people">
        {agents.map(agent=><div className="person" key={agent.id}>
          <button className="person-open" title={agent.name} aria-pressed={agent.active} onClick={()=>page.openAgent(agent)}>
            <b>{Array.from(agent.name)[0]}</b><span>{agent.name}<small>{agent.description}</small></span>
            {agent.kind!=="agent" && <small>{sdk.t(agent.kind==="own"?"own-bot":"external-bot")}</small>}
          </button>
          {!agent.invitation && !agent.detached && <button className="person-sessions"
            title={sdk.t("conversation-list")} aria-label={sdk.t("conversation-list")}
            aria-controls="sessions" aria-expanded={selected?.id===agent.id}
            onClick={()=>selected?.id===agent.id ? page.dismissPicker() : page.showAgentSessions(agent,true)}>
            <History/>
          </button>}
        </div>)}
        {!agents.length && <p>{sdk.t("no-assistants")}</p>}
      </div>
    </aside>
    {(page.projects || page.managing) && <Picker page={page} id={page.projects?"projects":"assistants"} name={sdk.t(page.projects?"switch-project":"manage-agents")}>
      <Directory key={page.projects?"projects":"assistants"} page={page} projects={page.projects}/>
    </Picker>}
    {selected && <AgentSessions key={selected.id} page={page} agent={selected}
      onPointerEnter={()=>page.keepSessionPickerOpen()} onPointerLeave={()=>page.scheduleSessionPickerClose()}/>}
  </>;
}

function Dock({ page }) {
  const {front,running}=page;
  const rail=useRef(null);
  useLayoutEffect(()=>{
    rail.current.querySelector('[aria-pressed="true"]')?.scrollIntoView({block:"nearest",inline:"nearest"});
  },[front,running.length]);
  const chat=page.frames.get("conversation");
  const {system,launcher}=page.snapshot;
  return <nav id="tasks" aria-label={sdk.t("desktop-taskbar")} data-pinory-cover="" data-pinory-layer="800">
    <button id="apps" title={sdk.t("apps")} aria-expanded={!!page.launcher} onClick={()=>page.menu(!page.launcher)}>
      <LayoutGrid/><span>{sdk.t("apps")}</span>
      {launcher.error && <b className="badge" aria-label={sdk.t("app-error")}>!</b>}
    </button>
    {chat && <button id="chat" title={page.chatTitle} data-running="" aria-pressed={front==="conversation" || page.chatVisible}
      onClick={()=>page.toggle("conversation")}>
      <MessageCircle/><span>{chat.item.name}</span>
    </button>}
    <button id="settings" title={sdk.t("settings")} data-running={page.snapshot.settings ? "" : undefined}
      aria-pressed={front==="settings"} onClick={()=>page.toggle("settings")}>
      <Settings/><span>{sdk.t("settings")}</span>
    </button>
    <ProjectProcessManagerControl sdk={sdk} state={page.snapshot.processes}
      sessionId={page.snapshot.sessions.find(item=>item.active)?.id} id="process-manager"
      className="process-manager-trigger" presentation="host" showLabel
      onManageExtensions={()=>sdk.settings.open("skillManager")}/>
    {system.approvals>0 && <button id="approvals" title={`${sdk.t("approvals")} (${system.approvals})`} onClick={sdk.system.approvals}>
      <ShieldCheck/><span>{sdk.t("approvals")}</span><b className="badge">{system.approvals}</b>
    </button>}
    <div id="running" ref={rail} aria-label={sdk.t("open-windows")}>
      {running.map(({id,item})=><button key={id} title={item.dirty ? `${item.name} ${sdk.t("unsaved-note")}` : item.name} aria-pressed={front===id}
        onClick={()=>page.toggle(id)}>
        {item.app?<AppIcon id={item.app}/>:<AppWindow/>}<span>{item.name}</span>
        {item.dirty && <b className="unsaved" aria-label={sdk.t("settings-unsaved")}/>}
      </button>)}
    </div>
    <button id="auxiliary" title={sdk.t(page.docked?"hide-auxiliary":"auxiliary")} aria-expanded={!!page.docked}
      onClick={()=>page.toggleAuxiliary()}>
      <PanelRight/><span>{sdk.t("auxiliary")}</span>
    </button>
    {(front || page.showingDesktop) && <button id="desktop" aria-pressed={!!page.showingDesktop}
      title={sdk.t(page.showingDesktop?"restore-windows":"show-desktop")} onClick={()=>page.toggleDesktop()}>
      <Monitor/><span>{sdk.t(page.showingDesktop?"restore-windows":"show-desktop")}</span>
    </button>}
  </nav>;
}

function Launcher({ page }) {
  const [filter,setFilter]=useState("");
  const {apps,launcher}=page.snapshot;
  const search=useRef(null);
  const results=useRef(null);
  const catalog=useMemo(()=>{
    const names=new Map();
    for (const app of apps) names.set(app.name,(names.get(app.name)??0)+1);
    return apps.map(app=>({
      app,
      detail:names.get(app.name)>1 ? app.id : "",
      keywords:[app.name,app.packageName,app.id].join(" ").toLocaleLowerCase(),
    }));
  },[apps]);
  const needle=filter.trim().toLocaleLowerCase();
  const list=needle ? catalog.filter(entry=>entry.keywords.includes(needle)) : catalog;
  const close=()=>{
    page.menu(false);
    document.getElementById("apps")?.focus({preventScroll:true});
  };
  const navigate=e=>{
    if (e.nativeEvent.isComposing) return;
    if (e.key==="Escape") { e.preventDefault(); close(); return; }
    const input=e.target===search.current;
    if (input && e.key==="Enter") {
      if (list.length && !list[0].app.loading) page.launch(list[0].app);
      return;
    }
    if (!["ArrowDown","ArrowUp","ArrowLeft","ArrowRight"].includes(e.key) || input && e.key!=="ArrowDown") return;
    const buttons=Array.from(results.current.querySelectorAll("button:first-child"));
    const index=buttons.indexOf(e.target);
    if (!input && index===-1) return;
    const columns=getComputedStyle(results.current).gridTemplateColumns.split(" ").length;
    const next=input ? 0 : index+({ArrowLeft:-1,ArrowRight:1,ArrowDown:columns,ArrowUp:-columns})[e.key];
    e.preventDefault();
    if (next<0 && e.key==="ArrowUp") search.current.focus();
    else buttons[next]?.focus();
  };
  return <>
    <button className="backdrop" tabIndex={-1} aria-label={sdk.t("close-app-menu")} onClick={close}/>
    <section id="launcher" role="dialog" aria-label={sdk.t("all-apps")} data-pinory-cover="" data-pinory-layer="900"
      onKeyDown={navigate} onBlur={e=>{if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) page.menu(false);}}>
      <header>
        <strong>{sdk.t("all-apps")}</strong>
        <label><Search/><input type="search" ref={search} value={filter} placeholder={sdk.t("search-apps")} aria-label={sdk.t("search-apps")}
          autoFocus onChange={e=>{setFilter(e.target.value);results.current.scrollTop=0;}}/></label>
        <button title={sdk.t("close")} onClick={close}><X/></button>
      </header>
      {launcher.error && <button className="error" onClick={sdk.apps.errors}><CircleAlert/>{sdk.t("app-error")}</button>}
      <div id="results" ref={results}>
        {list.map(({app,detail})=><div key={app.id}>
          <button aria-label={detail ? `${app.name} · ${detail}` : app.name} title={detail ? `${app.name} · ${detail}` : app.name}
            disabled={app.loading} onClick={()=>page.launch(app)}>
            <AppIcon id={app.id}/><span>{app.name}</span>
            {detail && <small>{detail}</small>}
          </button>
          <button title={sdk.t(app.pinned?"unpin-app":"pin-app")} aria-pressed={app.pinned}
            onClick={()=>sdk.apps.pin(app.id)}>{app.pinned?<PinOff/>:<Pin/>}</button>
        </div>)}
      </div>
      {!list.length && <p>{sdk.t("no-app-results")}</p>}
    </section>
  </>;
}

function Scene({page}) {
  if (page.mobile) return <div className="mobile"><Phone page={page}/></div>;
  const order=page.visible;
  return <div className="wide">
    <main id="desk" style={{height:page.deskHeight}}>
      {!page.maximized && <div className="surface" data-compact={page.workWidth<=580 || undefined}
        style={{width:page.workWidth,"--dock-offset":`${page.width-page.workWidth}px`}}>
        <Home page={page}/><Shortcuts page={page}/>
      </div>}
      {order.map((id,index)=>
        <Window key={id} frame={page.frames.get(id)} layer={2*index+2} front={id===page.front}/>)}
      {page.docked && <Auxiliary page={page}/>}
    </main>
    {!page.maximized && <Dock page={page}/>}
    {page.launcher && <Launcher page={page}/>}
  </div>;
}

new Desktop().start(Scene);
