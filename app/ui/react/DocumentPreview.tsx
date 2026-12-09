import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { ArrowUpRight, PanelRight, X } from "lucide-react";
import { useUiText } from "../app/interface-messages";
import { useInterfaceLanguage } from "../app/interface-language";
import { watchAppEventChannel } from "../app/app-events";
import { observeLayout } from "../app/observe-layout";
import type { DocumentPreviews, PreviewTab } from "../app/document-previews";
import { previewContextMessage } from "../../../resources/extension-runtime/document-preview";
import "./document-preview.css";

/** Slots may unmount when a theme changes page. Frames remain at one stable
 * DOM location until close; iframe reparenting would navigate older browsers. */
export class PreviewSlots {
  private slots=new Map<string,HTMLElement>();
  private listeners=new Set<()=>void>();
  subscribe=(notify:()=>void)=>{this.listeners.add(notify);return ()=>{this.listeners.delete(notify);};};
  get=(id:string)=>this.slots.get(id);
  set(id:string,node:HTMLElement|null,previous:HTMLElement|null) {
    if(node)this.slots.set(id,node); else if(this.slots.get(id)===previous)this.slots.delete(id); else return;
    for(const notify of this.listeners)notify();
  }
}
export const PreviewSlotContext=createContext<PreviewSlots|null>(null);

export function PreviewSlot({tab,model,showClose=true}:{tab:PreviewTab;model:DocumentPreviews;showClose?:boolean}) {
  const slots=useContext(PreviewSlotContext)!, previous=useRef<HTMLElement|null>(null),text=useUiText();
  const bind=useCallback((node:HTMLDivElement|null)=>{slots.set(tab.id,node,previous.current);previous.current=node;},[slots,tab.id]);
  const move=tab.placement==="workspace"?"auxiliary":"workspace",label=text(move==="workspace"?"previewToWorkspace":"previewToAuxiliary");
  return <section className="document-preview-slot" aria-label={tab.file.name}>
    <header><span className="document-preview-title"><strong>{tab.file.name}</strong><small title={tab.file.path}>{tab.file.path}</small></span>
      <button type="button" aria-label={label} title={label} onClick={()=>model.move(tab.id,move)}>{move==="workspace"?<ArrowUpRight/>:<PanelRight/>}</button>
      {showClose&&<button type="button" aria-label={text("closeAction")} title={text("closeAction")} onClick={()=>model.close(tab.id)}><X/></button>}
    </header>
    <div ref={bind} className="document-preview-viewport">{!tab.lease && <div role="status">{tab.error??text("previewLoading")}
      {tab.error && <button onClick={()=>model.load(tab.id)}>{text("retry")}</button>}</div>}</div>
  </section>;
}

export function PreviewFrame({tab,model}:{tab:PreviewTab;model:DocumentPreviews}) {
  const slots=useContext(PreviewSlotContext)!, lease=tab.lease!, ref=useRef<HTMLIFrameElement>(null),text=useUiText();
  const slot=useSyncExternalStore(slots.subscribe,()=>slots.get(tab.id));
  const locale=useInterfaceLanguage(),[visible,setVisible]=useState(false);
  const send=useRef(()=>{});
  send.current=()=>ref.current?.contentWindow?.postMessage({type:previewContextMessage,context:{
    url:new URL(lease.url,location.href).href,name:lease.name,mimeType:lease.mimeType,size:lease.size,locale,
    fragment:tab.file.fragment,line:tab.file.line,active:visible&&!document.hidden,
  }},"*");
  useLayoutEffect(()=>{
    const frame=ref.current!;if(!slot){frame.hidden=true;setVisible(false);return;}
    const ancestors:HTMLElement[]=[];for(let el:HTMLElement|null=slot;el;el=el.parentElement){ancestors.push(el);if(el.matches("main.workspace"))break;}
    const sync=()=>{
      const rect=slot.getBoundingClientRect(), shown=rect.width>0&&rect.height>0&&getComputedStyle(slot).visibility!=="hidden";
      frame.hidden=!shown;setVisible(shown);
      if(shown){
        const layer=ancestors.map(el=>Number(getComputedStyle(el).zIndex)||0).reduce((a,b)=>Math.max(a,b),0);
        Object.assign(frame.style,{left:`${rect.left}px`,top:`${rect.top}px`,width:`${rect.width}px`,height:`${rect.height}px`,zIndex:String(layer+1)});
      }
    };
    sync();
    const stop=observeLayout(ancestors,sync);
    const mutations=new MutationObserver(sync);
    for(const el of ancestors)mutations.observe(el,{attributes:true,attributeFilter:["hidden","style","class","data-window-maximized","data-window-front"]});
    window.addEventListener("scroll",sync,true);window.addEventListener("resize",sync);
    return ()=>{stop();mutations.disconnect();window.removeEventListener("scroll",sync,true);window.removeEventListener("resize",sync);};
  },[slot,tab.placement]);
  useEffect(()=>{send.current();},[locale,visible,tab.file.fragment,tab.file.line]);
  useEffect(()=>{
    const abort=new AbortController();
    const ready=(event:MessageEvent)=>{
      if(event.source!==ref.current?.contentWindow)return;
      if(event.data?.type==="pinory/document-preview-ready")send.current();
      if(event.data?.type==="pinory/document-preview-placement" && (event.data.placement==="workspace"||event.data.placement==="auxiliary"))
        model.suggest(tab.id,lease.token,event.data.placement);
    };
    const visibility=()=>send.current();window.addEventListener("message",ready);document.addEventListener("visibilitychange",visibility);
    // Fail closed on loss of the live authorization channel. Retry is explicit.
    const invalidate=()=>{if(!abort.signal.aborted)model.invalidate(tab.id,lease.token,text("previewExpired"));};
    void watchAppEventChannel({token:lease.token,signal:abort.signal,connected:async()=>{},event:e=>{if(e.type==="invalidated")invalidate();}}).catch(invalidate);
    return ()=>{abort.abort();window.removeEventListener("message",ready);document.removeEventListener("visibilitychange",visibility);};
  },[model,tab.id,lease.token]);
  return <iframe ref={ref} data-preview-id={tab.id} className="document-preview-frame" title={lease.name} sandbox="allow-scripts" referrerPolicy="no-referrer"
    src={lease.rendererUrl} onLoad={()=>send.current()}/>;
}
