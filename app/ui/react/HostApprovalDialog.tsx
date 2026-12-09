import { useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {createPortal} from "react-dom";
import { ShieldCheck, ChevronRight } from "lucide-react";

function watchFullscreen(update:()=>void){document.addEventListener("fullscreenchange",update);return ()=>document.removeEventListener("fullscreenchange",update);}
function fullscreenTarget(){return document.fullscreenElement;}

export function ApprovalReminder({label,entry,onOpen}:{label:string;entry:HTMLButtonElement|null;onOpen:(origin:HTMLElement|null)=>void}) {
  const reminder=useRef<HTMLDivElement>(null);
  const origin=useRef<HTMLElement|null>(null);
  const fullscreen=useSyncExternalStore(watchFullscreen,fullscreenTarget);
  const [reachable,setReachable]=useState(false);
  useLayoutEffect(()=>{
    if (!entry || (fullscreen && !fullscreen.contains(entry))) { setReachable(false); return; }
    const measure=()=>{
      const {x,y,width,height}=entry.getBoundingClientRect();
      const hit=document.elementFromPoint(x+width/2,y+height/2);
      setReachable(Boolean(width&&height&&!entry.disabled&&entry.checkVisibility?.({opacityProperty:true,visibilityProperty:true})!==false&&hit&&entry.contains(hit)));
    };
    // Only watch while this theme actually renders an entry and there is work to review.
    let frame=0;
    const schedule=()=>{if(!frame) frame=requestAnimationFrame(()=>{frame=0;measure();});};
    const changes=new MutationObserver(schedule);
    changes.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:["class","style","open","inert","hidden"]});
    const intersection=new IntersectionObserver(schedule);
    intersection.observe(entry);
    const events=["resize","scroll","toggle","transitionend","animationend"];
    events.forEach(type=>window.addEventListener(type,schedule,true));
    measure();
    return ()=>{changes.disconnect();intersection.disconnect();cancelAnimationFrame(frame);events.forEach(type=>window.removeEventListener(type,schedule,true));};
  },[entry,fullscreen]);
  useLayoutEffect(()=>{
    if(reachable)return;
    const node=reminder.current!;
    // The host owns fullscreen; its reminder must remain reachable above the App surface.
    node.showPopover?.();return ()=>node.hidePopover?.();
  },[fullscreen,reachable]);
  if(reachable)return null;
  const view=<div ref={reminder} popover="manual" className="host-approval-reminder">
    <button type="button" aria-label={label} onFocus={e=>{if(e.relatedTarget instanceof HTMLElement) origin.current=e.relatedTarget;}}
      onClick={()=>onOpen(origin.current)}><ShieldCheck aria-hidden="true" size={16}/><span role="status">{label}</span><ChevronRight aria-hidden="true" size={14}/></button>
  </div>;
  return fullscreen?createPortal(view,fullscreen):view;
}

export function HostApprovalDialog({ label, children, credential = false, returnFocus, onLater }: { label: string; children: ReactNode; credential?: boolean; returnFocus?:HTMLElement|null; onLater?:()=>void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const fullscreen=useSyncExternalStore(watchFullscreen,fullscreenTarget);
  useLayoutEffect(() => {
    const node = dialog.current!;
    const origin=returnFocus??(document.activeElement instanceof HTMLElement?document.activeElement:null);
    node.showModal();
    (node.querySelector<HTMLElement>("[data-approval-initial-focus]") ?? node).focus({ preventScroll: true });
    return () => {node.close();if(origin?.isConnected&&!document.querySelector("dialog:modal")) origin.focus({preventScroll:true});};
  }, [fullscreen]);
  const view=<dialog ref={dialog} tabIndex={-1} className={`host-approval-dialog${credential ? " host-credential-dialog" : ""}`} aria-label={label}
    onCancel={event => {event.preventDefault();onLater?.();}}>{children}</dialog>;
  return fullscreen?createPortal(view,fullscreen):view;
}
