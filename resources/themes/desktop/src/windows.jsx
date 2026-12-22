import { ArrowUpRight, Copy, MessageCircle, Minus, PanelRight, Plus, X } from "lucide-react";
import { useLayoutEffect, useReducer, useRef } from "react";
import { activeTab, SettingsPane, sdk, WorkspacePages } from "@pinory/theme-ui";

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const edges = ["n","e","s","w","ne","nw","se","sw"];
const isApp = id => id.startsWith("app:");

// The host owns one temporary directory. Keep its lifetime tied to the open picker.
class SessionPicker {
  query = "";
  constructor(page, owner) {
    this.page = page;
    this.owner = owner;
    this.stop = sdk.subscribe((_,event) => {
      if (event.type !== "operation") return;
      if (event.command === "sessions.browse" && event.id === owner) {
        this.failed = !event.ok;
      } else if (event.command === this.opening?.command && event.id === this.opening.id) {
        this.opening = undefined;
        if (event.ok) return page.menu(false);
        this.openFailed = !event.cancelled;
      } else return;
      page.invalidate();
    });
  }
  browse(query) {
    this.query = query;
    this.openFailed = false;
    this.failed = !sdk.sessions.browse(this.owner,query);
    this.page.invalidate();
  }
  open(id) {
    if (this.opening) return;
    const sent = id ? sdk.sessions.open(this.owner,id) : sdk.sessions.create(this.owner);
    this.openFailed = !sent;
    if (sent) this.opening = id ? { command:"sessions.open", id } : { command:"sessions.create", id:this.owner };
    this.page.invalidate();
  }
  dispose() {
    this.stop();
    sdk.sessions.release();
  }
}

class WindowFrame {
  constructor(manager, item, index) {
    this.manager = manager;
    this.item = item;
    this.id = item.id;
    this.key = isApp(item.id) ? `app:${item.app}` : item.id;
    this.offset = (index % 5) * 24;
    this.restore();
  }
  restore() {
    const saved = sdk.state.get("window-bounds")?.[this.key];
    if (saved && ["x","y","width","height"].every(k => Number.isFinite(saved[k]) && saved[k] >= 0 && saved[k] <= 32768))
      this.rect = saved;
  }
  boundsFor(mode) {
    const { width, deskHeight:h, dockWidth } = this.manager;
    if (mode === "max") return { x:0, y:0, width, height:h };
    if (mode === "dock") return { x:width-dockWidth, y:0, width:dockWidth, height:h };
    const w = this.manager.workWidth;
    const small = this.id === "directory";
    const chat = this.id === "conversation";
    const offset = this.offset;
    const beside = this.manager.docked && !small;
    const size = clamp(this.rect?.width ?? (small ? 354 : chat ? 540 : beside ? w : Math.min(1120, w > 1150 ? w-340 : w*.88)), 300, w);
    const top = beside ? 0 : small ? 20 : chat ? 18 : Math.min(128, h*.17) + offset;
    const height = clamp(this.rect?.height ?? (beside ? h : small || chat ? h-44 : h-Math.min(128,h*.17)-36), 210, h);
    const left = small ? 270 : chat ? (w-size)/2 : (w-size > 304 ? 282 : (w-size)/2) + offset;
    return { x:clamp(this.rect?.x ?? left,0,w-size), y:clamp(this.rect?.y ?? top,0,h-height), width:size,height };
  }
  get bounds() { return this.boundsFor(this.mode); }
  snap(x,dx) {
    if (this.id==="conversation" && dx>12 && x>=this.manager.width-46) return "dock";
  }
  toggle(mode) {
    if (mode==="dock") return this.manager.currentChat();
    this.mode = this.mode==="max" ? undefined : "max";
    this.manager.open(this.id);
  }
  move(edge,start,dx,dy) {
    const { workWidth:w, deskHeight:h } = this.manager;
    let { x,y,width,height } = start;
    if (edge === "move") { x+=dx; y+=dy; }
    else {
      if (edge.includes("w")) { x=clamp(x+dx,0,x+width-300); width+=start.x-x; }
      if (edge.includes("n")) { y=clamp(y+dy,0,y+height-210); height+=start.y-y; }
      if (edge.includes("e")) width=clamp(width+dx,300,w-x);
      if (edge.includes("s")) height=clamp(height+dy,210,h-y);
    }
    this.rect={x,y,width,height};
  }
  remember() {
    this.rect=this.bounds;
    if (!this.manager.snapshot.writable || this.manager.mobile) return;
    const old = Object.entries(sdk.state.get("window-bounds") ?? {}).filter(([key])=>key!==this.key).slice(-63);
    sdk.state.set("window-bounds",{...Object.fromEntries(old),[this.key]:this.rect});
  }
}

export class Desktop extends WorkspacePages {
  frames = new Map();
  order = [];
  get mobile() { return this.snapshot.narrow || this.snapshot.immersive; }
  get grouped() { return this.snapshot.hasPreviews; }
  get front() { return this.showingDesktop ? undefined : this.order.findLast(id=>this.floating(id)); }
  get maximized() { return this.frames.get(this.front)?.mode === "max"; }
  get deskHeight() { return Math.max(1,this.height - (this.maximized ? 0 : 88)); }
  get chatDocked() { return this.frames.get("conversation")?.mode==="dock" && this.order.includes("conversation"); }
  get chatVisible() { return this.chatDocked && !(this.showingInspector && this.snapshot.inspector); }
  get chatTitle() {
    const {agents,sessions}=this.snapshot;
    return [agents.find(a=>a.active)?.name ?? sdk.t("chat"),sessions.find(s=>s.active)?.name].filter(Boolean).join(" · ");
  }
  get docked() { return !this.maximized && (this.chatDocked || this.snapshot.inspector); }
  get maxDockWidth() { return Math.max(320,Math.min(this.width-320,760)); }
  get dockWidth() { return clamp(this.panelWidth ?? clamp(Math.round(this.width*.35),354,520),320,this.maxDockWidth); }
  get workWidth() { return this.width - (this.docked ? this.dockWidth : 0); }
  floating(id) { return !(this.grouped && isApp(id)) && this.frames.get(id)?.mode!=="dock"; }
  get visible() {
    if (this.showingDesktop) return [];
    if (this.maximized) return [this.front];
    return this.order.filter(id=>this.floating(id));
  }
  toggleDesktop() {
    this.dismissMenus();
    this.showingDesktop=!this.showingDesktop;
    this.invalidate();
  }
  get running() {
    return [...this.frames.values()].filter(frame=>this.grouped ? frame.id==="applications" : isApp(frame.id));
  }
  resizeDock(width, save) {
    this.panelWidth = clamp(Math.round(width),320,this.maxDockWidth);
    if (save && this.snapshot.writable) sdk.state.set("dock-width",this.panelWidth);
    this.invalidate();
  }
  dismissMenus() {
    clearTimeout(this.sessionPickerCloseTimer);
    this.sessionPickerCloseTimer=undefined;
    this.picker?.dispose();
    this.launcher=false;
    this.picker=undefined;
    this.projects=false;
    this.managing=false;
  }
  dismissPicker() {
    const id=this.projects?"projects":this.managing?"assistants":"sessions";
    document.querySelector(`#agents [aria-controls="${id}"][aria-expanded="true"]`)?.focus({preventScroll:true});
    this.menu(false);
  }
  menu(open) {
    this.dismissMenus();
    this.launcher = open;
    this.invalidate();
  }
  pickProject() {
    const open=!this.projects;
    this.dismissMenus();
    this.projects=open;
    this.invalidate();
  }
  manageAgents() {
    const open=!this.managing;
    this.dismissMenus();
    this.managing=open;
    this.invalidate();
  }
  keepSessionPickerOpen() {
    clearTimeout(this.sessionPickerCloseTimer);
    this.sessionPickerCloseTimer=undefined;
  }
  scheduleSessionPickerClose() {
    clearTimeout(this.sessionPickerCloseTimer);
    if (!this.picker) return;
    this.sessionPickerCloseTimer=setTimeout(()=>{
      this.sessionPickerCloseTimer=undefined;
      if (this.picker) this.menu(false);
    },180);
  }
  showAgentSessions(agent, focus=false) {
    if (this.mobile || agent.invitation || agent.detached) return;
    this.keepSessionPickerOpen();
    if (this.picker?.owner === agent.id) {
      if (focus && !this.picker.focus) {
        this.picker.focus=true;
        this.invalidate();
      }
      return;
    }
    this.dismissMenus();
    this.picker=new SessionPicker(this,agent.id);
    this.picker.focus=focus;
    this.picker.browse("");
  }
  openAgent(agent) {
    this.dismissMenus();
    sdk.agents.select(agent.id);
    this.invalidate();
  }
  currentChat() {
    this.showingInspector=false;
    this.minimize("directory");
    this.open("conversation","dock");
  }
  showInspector() {
    this.showingInspector=true;
    if (!this.snapshot.inspector) sdk.views.show("inspector");
    this.invalidate();
  }
  selectPanel(id) {
    if (!sdk.panels.select(id)) return;
    this.showingInspector=true;
    this.invalidate();
  }
  hideAuxiliary() {
    this.manual=false;
    this.showingInspector=false;
    if (this.snapshot.inspector) sdk.views.close("inspector");
    if (this.chatDocked) this.minimize("conversation");
    this.invalidate();
  }
  toggleAuxiliary() {
    this.dismissMenus();
    if (this.docked) return this.hideAuxiliary();
    this.manual=true;
    this.showInspector();
  }
  popChat() {
    this.frames.get("conversation").mode=undefined;
    if (this.manual) this.showInspector();
    else if (this.snapshot.inspector) sdk.views.close("inspector");
    this.open("conversation");
  }
  open(id, mode) {
    if (!this.items.has(id)) return;
    this.showingDesktop=false;
    if (!this.frames.has(id)) this.frames.set(id,new WindowFrame(this,this.items.get(id),this.frames.size));
    if (mode) this.frames.get(id).mode = mode;
    // Bound the visible stack to the SDK's layout budget; older windows stay in the Dock.
    this.order = [...this.order.filter(key=>key!==id),id].slice(-30);
    this.dismissMenus();
    if (!this.syncing) this.invalidate();
  }
  minimize(id) {
    this.order=this.order.filter(key=>key!==id);
    if (!this.order.some(key=>this.floating(key))) this.showingDesktop=false;
    if (!this.syncing) this.invalidate();
  }
  close(id) {
    if (id==="directory" || id==="conversation") {
      this.frames.delete(id);
      this.minimize(id);
    } else sdk.views.close(id);
  }
  toggle(id) {
    this.dismissMenus();
    if (id==="conversation" && this.frames.get(id)?.mode==="dock") {
      if (!this.chatVisible) return this.currentChat();
      if (!this.manual) return this.hideAuxiliary();
      this.showInspector();
      return this.minimize(id);
    }
    if (this.front === id) return this.minimize(id);
    if (id === "settings" && !this.snapshot.settings) return sdk.settings.open();
    if (isApp(id)) sdk.views.show(id);
    this.open(id);
  }
  launch(app) {
    this.menu(false);
    const existing=!this.mobile && this.snapshot.tabs.find(tab=>tab.app===app.id);
    if (existing) this.open(this.grouped ? "applications" : existing.id);
    sdk.apps.open(app.id);
  }
  sync(event, previous) {
    const s=this.snapshot;
    if (this.mobile) {
      const entering=!previous.narrow && !previous.immersive || previous.immersive && !s.immersive;
      if (entering || s.immersive || event.type==="show" || event.type==="focus") this.dismissMenus();
      super.sync(entering ? {type:"init"} : event,previous);
      if (event.type==="show" && event.id==="conversation" && this.selection==="applications") this.page="applications";
      return;
    }
    const entering=previous.narrow || previous.immersive;
    if (entering || this.picker && !s.agents.some(a=>a.id===this.picker.owner)) this.dismissMenus();
    if (event.type==="focus") {
      if (event.id!=="inspector" && this.front!==event.id && !(event.id==="conversation" && this.chatDocked))
        this.open(event.id);
      this.dismissMenus();
      return;
    }
    this.syncing=true;
    if (s.writable && (event.type==="init" || !previous.writable || previous.narrow || previous.immersive)) {
      const width = sdk.state.get("dock-width");
      if (Number.isFinite(width)) this.panelWidth=width;
    }
    const active=activeTab(s);
    const group=this.grouped && (s.tabs.length || s.hasPreviews) ? [{
      id:"applications", name:s.preview ? sdk.t("apps") : active?.name ?? sdk.t("apps"), app:s.preview ? undefined : active?.app,
    }] : [];
    const items=[...s.tabs,...group,{id:"directory",name:sdk.t("project-conversations")},
      {id:"conversation",name:s.agents.find(a=>a.active)?.name ?? sdk.t("chat")}];
    if (s.settings) items.push({id:"settings",name:sdk.t("settings")});
    this.items=new Map(items.map(item=>[item.id,item]));
    for (const [id,frame] of this.frames) {
      if (!this.items.has(id)) {
        this.minimize(id);
        this.frames.delete(id);
      } else {
        frame.item=this.items.get(id);
        if (s.writable && !previous.writable) frame.restore();
      }
    }
    for (const item of this.grouped ? group : s.tabs) if (!this.frames.has(item.id)) this.open(item.id);
    const selected=this.grouped ? group[0]?.id : active?.id;
    // Closing an app must not restore a minimized neighbour just because the host selected it.
    if (selected && (entering && this.page==="applications" || this.selected!==selected && (!this.selected || this.items.has(this.selected)) ||
        this.grouped && this.active!==active?.id || this.selected==="applications" && !this.grouped)) this.open(selected);
    this.active=active?.id;
    this.selected=selected;
    if (s.inspector && (!previous.inspector || entering || event.type==="init")) {
      this.showingInspector=true;
      if (!this.chatDocked) this.manual=true;
    } else if (!s.inspector) {
      this.showingInspector=false;
      this.manual=false;
    }
    if (entering && this.page==="conversation" && !s.inspector) this.currentChat();
    if (s.settings && (entering || s.settingsRequest!==previous.settingsRequest || !this.frames.has("settings"))) this.open("settings");
    if (event.type==="dismiss") this.minimize(event.id);
    if (event.type==="show") {
      if (event.id==="directory" && this.front==="directory") this.minimize("directory");
      else if (event.id==="inspector") this.showingInspector=true;
      else if (event.id==="conversation") this.currentChat();
      else this.open(event.id==="applications" && selected ? selected : event.id);
    }
    this.syncing=false;
  }
}

function useWindowDrag(frame) {
  const drag=useRef(null);
  const [,redraw]=useReducer(n=>n+1,0);
  const handlers=edge=>({
    onPointerDown(e) {
      if (!e.isPrimary || e.button || frame.mode || e.target.closest("button")) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current={x:e.clientX,y:e.clientY,rect:frame.bounds};
    },
    onPointerMove(e) {
      const start=drag.current;
      if (!start || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
      const dx=e.clientX-start.x,dy=e.clientY-start.y;
      frame.move(edge,start.rect,dx,dy);
      start.snap=edge==="move" && frame.snap(e.clientX,dx);
      redraw();
    },
    onPointerUp(e) {
      const start=drag.current;
      drag.current=null;
      if (!start) return;
      if (e.clientX===start.x && e.clientY===start.y) {
        if (start.snap) redraw();
        return;
      }
      const snap=edge==="move" && frame.snap(e.clientX,e.clientX-start.x);
      if (snap) {
        frame.rect=start.rect;
        frame.toggle(snap);
      } else {
        frame.move(edge,start.rect,e.clientX-start.x,e.clientY-start.y);
        frame.remember();
      }
      redraw();
    },
    onLostPointerCapture() {
      if (!drag.current) return;
      frame.rect=drag.current.rect;
      drag.current=null;
      redraw();
    },
  });
  const snap=drag.current?.snap;
  return {handlers, preview:snap && frame.boundsFor(snap)};
}

function DockDivider({ manager, name }) {
  const drag=useRef(null);
  const width=manager.dockWidth;
  const finish=()=>{
    if (!drag.current) return;
    drag.current=null;
    manager.resizeDock(manager.dockWidth,true);
  };
  return <div className="dock-divider" role="separator" tabIndex={0} aria-orientation="vertical"
    aria-label={name} aria-valuenow={width} aria-valuemin={320} aria-valuemax={manager.maxDockWidth}
    onPointerDown={e=>{
      if (e.button || !e.isPrimary) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current={width,x:e.clientX};
    }}
    onPointerMove={e=>{
      if (drag.current && e.currentTarget.hasPointerCapture(e.pointerId))
        manager.resizeDock(drag.current.width+drag.current.x-e.clientX);
    }}
    onPointerUp={finish} onLostPointerCapture={finish}
    onKeyDown={e=>{
      const step=e.shiftKey ? 64 : 24;
      const next=({ArrowLeft:width+step,ArrowRight:width-step,Home:320,End:manager.maxDockWidth})[e.key];
      if (next===undefined) return;
      e.preventDefault();
      manager.resizeDock(next,true);
    }}/>;
}

export function Auxiliary({ page }) {
  const name=page.chatDocked ? page.chatTitle : sdk.t("auxiliary");
  const chat=page.chatVisible;
  const panels=page.snapshot.panels;
  const active=chat ? "chat" : panels.find(item=>item.active)?.id;
  const tabs=useRef(null);
  useLayoutEffect(()=>{
    tabs.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({block:"nearest",inline:"nearest"});
  },[active]);
  const tabKeys=event=>{
    if (event.target.getAttribute("role")!=="tab" || !["Home","End","ArrowLeft","ArrowRight"].includes(event.key)) return;
    const options=[...tabs.current.querySelectorAll('[role="tab"]')];
    const index=options.indexOf(event.target);
    const offset=event.key==="ArrowLeft"?-1:1;
    const next=event.key==="Home"?0:event.key==="End"?options.length-1:(index+offset+options.length)%options.length;
    event.preventDefault();
    options[next]?.focus();
  };
  return <aside className="auxiliary" style={{width:page.dockWidth}} aria-label={name}
    data-pinory-cover="" data-pinory-layer="70">
    <DockDivider manager={page} name={sdk.t("auxiliary")}/>
    <header>
      <PanelRight/><strong title={name}>{name}</strong>
      {page.chatDocked && <button title={sdk.t("pop-out")} onClick={()=>page.popChat()}><ArrowUpRight/></button>}
      <button title={sdk.t("hide-auxiliary")} onClick={()=>page.hideAuxiliary()}><X/></button>
    </header>
    {panels.length>0 && <nav className="panels" ref={tabs} role="tablist" aria-label={sdk.t("auxiliary-views")} onKeyDown={tabKeys}>
      {page.chatDocked && <button role="tab" aria-selected={chat} onClick={()=>page.currentChat()}><MessageCircle/>{sdk.t("chat")}</button>}
      {panels.map(item=><div className={item.closable?"panel-tab":"panel-tab-single"} key={item.id}>
        <button role="tab" title={item.name} aria-selected={active===item.id} onClick={()=>page.selectPanel(item.id)}><span>{item.name}</span></button>
        {item.closable && <button className="panel-tab-close" aria-label={`${sdk.t("close")} · ${item.name}`}
          title={`${sdk.t("close")} · ${item.name}`} onClick={()=>sdk.panels.close(item.id)}><X/></button>}
      </div>)}
    </nav>}
    <section data-pinory-view={chat ? "conversation-content" : "inspector-content"} data-pinory-layer="71"/>
  </aside>;
}

export function Window({ frame, layer, front }) {
  const {handlers:drag,preview}=useWindowDrag(frame);
  const { manager, item, id, mode }=frame;
  const { x,y,width,height }=frame.bounds;
  const maximized=mode==="max";
  return <>
  {preview && <div className="snap-target" style={{left:preview.x,width:preview.width}}/>}
  <article data-pinory-cover="" data-pinory-layer={layer} className={`${front?"front":""} ${mode?"fixed":""}`}
    style={{left:x,top:y,width,height,zIndex:layer}} aria-label={item.name}
    onPointerDown={()=>{if(!front) manager.open(id);}}>
    <header {...drag("move")} onDoubleClick={e=>{if(!e.target.closest("button"))frame.toggle("max");}}>
      <div className="traffic">
        <button title={sdk.t("close")} onClick={()=>manager.close(id)}><X/></button>
        <button title={sdk.t("minimize")} onClick={()=>manager.minimize(id)}><Minus/></button>
        <button title={sdk.t(maximized?"restore":"maximize")} onClick={()=>frame.toggle("max")}>{maximized?<Copy/>:<Plus/>}</button>
      </div>
      <span>{id==="conversation" ? manager.chatTitle : item.name}{item.dirty && ` ${sdk.t("unsaved-note")}`}</span>
      {id==="conversation" && <button title={sdk.t("dock")} onClick={()=>frame.toggle("dock")}><PanelRight/></button>}
      {isApp(id) && <div className="actions" data-pinory-view={"controls:"+id} data-pinory-layer={layer+1}/>}
    </header>
    {id === "settings" ? <SettingsPane snapshot={manager.snapshot} layer={layer+1}/> :
      <section data-pinory-view={id === "conversation" ? "conversation-content" : id} data-pinory-layer={layer+1}/>}
    {!mode && edges.map(edge=><i key={edge} data-edge={edge} style={{cursor:`${edge}-resize`}} {...drag(edge)}/>)}
  </article></>;
}
