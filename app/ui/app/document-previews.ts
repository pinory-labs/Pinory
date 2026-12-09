import { makeObservable, observable, observableRef, runInAction } from "mobx";
import type { AppDocumentOpen } from "../../shared/apps.ts";
import type { AppIconName } from "../../shared/app-icons.ts";
import type { PreviewPlacement } from "../../../resources/extension-runtime/document-preview.ts";
import { createClientId } from "./client-id.ts";

export type PreviewLease = { token:string; rendererUrl:string; url:string; name:string; mimeType:string; size:number };
export type PreviewTab = {
  id:string; projectId:string; key:string; file:AppDocumentOpen; placement:PreviewPlacement;
  icon?:AppIconName; lease?:PreviewLease; error?:string; placementChosen:boolean;
};
type RequestLease = (view:PreviewTab, signal:AbortSignal)=>Promise<PreviewLease>;
export class DocumentPreviews {
  tabs: PreviewTab[] = [];
  workspace = "";
  auxiliary = "";
  selection?: { id:string; placement:PreviewPlacement };
  private jobs = new Map<string,AbortController>();
  private acquire: RequestLease;
  private release: (lease:PreviewLease)=>void;
  constructor(acquire:RequestLease, release:(lease:PreviewLease)=>void) {
    this.acquire=acquire;this.release=release;
    makeObservable(this,{ tabs:observableRef, workspace:observable, auxiliary:observable, selection:observableRef });
  }
  private update(id:string,patch:Partial<PreviewTab>) { this.tabs=this.tabs.map(tab=>tab.id===id?{...tab,...patch}:tab); }
  open(projectId:string,key:string,file:AppDocumentOpen,placement:PreviewPlacement,icon?:AppIconName) {
    const existing=this.tabs.find(tab=>tab.projectId===projectId && tab.key===key && tab.file.path===file.path && tab.file.siteEntry===file.siteEntry && tab.file.sourceConnection===file.sourceConnection);
    if(existing) { this.update(existing.id,{file,icon}); this.focus(existing.id); if(existing.error) this.load(existing.id); return; }
    const id=`preview:${createClientId()}`;
    this.tabs=[...this.tabs,{id,key,file,icon,projectId,placement,placementChosen:!!file.placement}]; this.focus(id); this.load(id);
  }
  focus(id:string) {
    const tab=this.tabs.find(t=>t.id===id); if(!tab)return;
    this[tab.placement]=id;this.selection={id,placement:tab.placement};
  }
  move(id:string,placement:PreviewPlacement) {
    const tab=this.tabs.find(t=>t.id===id); if(!tab)return;
    if(tab.placement!==placement)this.forgetSelection(tab);
    this.update(id,{placement,placementChosen:true});
    this.focus(id);
  }
  suggest(id:string,token:string,placement:PreviewPlacement) {
    const tab=this.tabs.find(t=>t.id===id);
    if(tab&&!tab.placementChosen&&tab.lease?.token===token&&this.selection?.id===id)this.move(id,placement);
  }
  private forgetSelection(tab:PreviewTab) {
    if(this[tab.placement]===tab.id)this[tab.placement]=this.tabs.filter(t=>t.id!==tab.id&&t.placement===tab.placement).at(-1)?.id??"";
  }
  load(id:string) {
    const previous=this.tabs.find(t=>t.id===id); if(!previous)return;
    this.jobs.get(id)?.abort();const job=new AbortController();this.jobs.set(id,job);
    if(previous.lease)this.release(previous.lease);
    this.update(id,{error:undefined,lease:undefined});
    // Close/move/project-switch need not wait for policy approval or disk I/O.
    void this.acquire(previous,job.signal).then(lease=>{
      if(this.jobs.get(id)!==job){this.release(lease);return;}
      runInAction(()=>this.update(id,{lease}));
    },error=>{if(this.jobs.get(id)===job)runInAction(()=>this.update(id,{error:String(error instanceof Error?error.message:error)}));})
      .finally(()=>{if(this.jobs.get(id)===job)this.jobs.delete(id);});
  }
  invalidate(id:string,token:string,message:string) {
    const tab=this.tabs.find(t=>t.id===id); if(tab?.lease?.token!==token)return;
    this.release(tab.lease);this.update(id,{error:message,lease:undefined});
  }
  close(id:string) {
    const tab=this.tabs.find(t=>t.id===id);if(!tab)return;
    const wasSelected=this.selection?.id===id;
    this.jobs.get(id)?.abort();this.jobs.delete(id);this.forgetSelection(tab);
    this.tabs=this.tabs.filter(t=>t.id!==id);if(tab.lease)this.release(tab.lease);
    if(wasSelected){
      const next=this[tab.placement];
      this.selection=next?{id:next,placement:tab.placement}:undefined;
    }
  }
  reset=()=>{ for(const tab of this.tabs)this.close(tab.id); };
}
export function createDocumentPreviews(request:typeof fetch) {
  return new DocumentPreviews(async(tab,signal)=>{
    const response=await request("/api/apps/document-preview",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({projectId:tab.projectId,key:tab.key,path:tab.file.path,siteEntry:tab.file.siteEntry,sourceConnection:tab.file.sourceConnection}),signal:AbortSignal.any([signal,AbortSignal.timeout(120_000)])});
    const data=await response.json();if(!response.ok)throw new Error(data.error??`HTTP ${response.status}`);return data;
  },lease=>{void globalThis.fetch("/api/apps/close",{method:"POST",headers:{"Content-Type":"application/json","x-pinory-app-connection":lease.token},
    body:"{}",keepalive:true,signal:AbortSignal.timeout(10000)}).catch(()=>{});});
}
