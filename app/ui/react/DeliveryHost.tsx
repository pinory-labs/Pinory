import { useEffect,useRef,useState } from "react";
import { ArrowUp, LayoutGrid, LogOut, RefreshCw, X } from "lucide-react";
import type { AppConnection } from "../../shared/apps";
import type { AuthStatus } from "../../shared/identity";
import { useUiText } from "../app/interface-messages";
import { ReactAppHost } from "./ReactAppHost";
import { useManagedBrand } from "./managed-brand";
import "./delivery.css";

type Choice={key:string;projectId:string;agent:boolean;icon?:string;label:string;until?:number;error?:string};
type Active={item:Choice;connection:AppConnection};
type Turn={question:string;answer:string;settled?:boolean};
type PendingTurn={id?:string;instanceId:string;sequence:number;controller:AbortController};
async function request(path:string,body?:unknown,token?:string,signal?:AbortSignal){
  const response=await fetch("/api/"+path,{method:body===undefined?"GET":"POST",cache:"no-store",signal,
    headers:{...(token&&{"X-Pinory-App-Connection":token}),...(body!==undefined&&{"Content-Type":"application/json"})},
    body:body===undefined?undefined:JSON.stringify(body)});
  if(response.status===401)location.replace("/");
  const value=await response.json();
  if(!response.ok)throw Object.assign(new Error(value.error??`HTTP ${response.status}`),{status:response.status});
  return value;
}
const dispose=(connection:AppConnection)=>void request("apps/close",{},connection.token).catch(()=>{});
export default function DeliveryHost({status}:{status:AuthStatus}){
  const tr=useUiText();
  const brand=useManagedBrand(status);
  const [choices,setChoices]=useState<Choice[]>(),[active,setActive]=useState<Active>();
  const [busy,setBusy]=useState(false),[error,fail]=useState(""),[menu,setMenu]=useState(false);
  const [chat,showChat]=useState(false),[details,showDetails]=useState(false),[draft,compose]=useState("");
  const [history,turns]=useState<Turn[]>([]),[pending,setPending]=useState(false),[dirty,setDirty]=useState(false);
  const [readError,setReadError]=useState("");
  const work=useRef<PendingTurn|undefined>(undefined),current=useRef<Active|undefined>(undefined);
  const opening=useRef(0);
  const errors:Record<string,string>={
    missing:tr("deliveryNotInstalled"),disabled:tr("deliveryDisabled"),
    source:tr("deliverySourceChanged"),project:tr("deliveryProjectUnavailable"),
    expired:tr("deliveryExpired"),incompatible:tr("deliveryUnavailable"),
  };
  function leave(){
    opening.current++;setBusy(false);
    if(current.current)dispose(current.current.connection);
    current.current=undefined;work.current?.controller.abort();work.current=undefined;setReadError("");
    setActive(undefined);showChat(false);setPending(false);turns([]);compose("");showDetails(false);setMenu(false);setDirty(false);
  }
  const canLeave=()=>!dirty||confirm(tr("deliveryDiscardChanges"));
  async function logout(){
    if(!canLeave())return;
    leave();
    try{await request("auth/logout",{});location.replace("/");}catch(e){fail(String(e));}
  }
  async function open(item:Choice,signal?:AbortSignal){
    const attempt=++opening.current;
    setBusy(true);fail("");
    try{
      const connection:AppConnection=await request("apps/open",{projectId:item.projectId,key:item.key,includeStartup:true});
      if(signal?.aborted||attempt!==opening.current){dispose(connection);return;}
      current.current={item,connection};setActive(current.current);
    }catch(e){if(!signal?.aborted&&attempt===opening.current)fail(String(e));}
    finally{if(!signal?.aborted&&attempt===opening.current)setBusy(false);}
  }
  useEffect(()=>{
    const controller=new AbortController();
    const {signal}=controller;
    void request("delivery/apps",undefined,undefined,signal).then(({apps}:{apps:Choice[]})=>{
      if(signal.aborted)return;
      setChoices(apps);
      if(apps.length===1&&!apps[0]!.error)void open(apps[0]!,signal);
    }).catch(e=>{if(!signal.aborted)fail(String(e));});
    return ()=>{controller.abort();opening.current++;work.current?.controller.abort();work.current=undefined;if(current.current)dispose(current.current.connection);current.current=undefined;};
  },[]);
  useEffect(()=>{
    const until=Math.min(status.managedAccess?.validUntil??Infinity,active?.item.until??Infinity);
    let timer:number|undefined;
    function check(){
      if(Date.now()>=until){leave();location.replace("/");return;}
      if(Number.isFinite(until))timer=window.setTimeout(check,Math.min(until-Date.now(),2147483647));
    }
    check();return ()=>clearTimeout(timer);
  },[active?.item.until,status.managedAccess?.validUntil]);
  function progress(event:Record<string,unknown>){
    const waiting=work.current;
    if(!waiting?.id||event.id!==waiting.id||typeof event.sequence!=="number"||event.sequence<=waiting.sequence)return;
    waiting.sequence=event.sequence;
    setReadError("");
    const settled=["failed","completed","cancelled"].includes(String(event.status));
    if(settled){work.current=undefined;waiting.controller.abort();setPending(false);}
    const answer=String(event.error||event.text||(event.status==="cancelled"?tr("cancelled"):""));
    if(answer||settled)turns(rows=>rows.map((row,i)=>i===rows.length-1?{...row,answer:answer||row.answer,settled}:row));
  }
  async function syncWork(connection:AppConnection,channel?:AbortSignal){
    const waiting=work.current;
    if(!waiting?.id||waiting.instanceId!==connection.instanceId||current.current?.connection.token!==connection.token)return;
    const signal=AbortSignal.any([waiting.controller.signal,AbortSignal.timeout(15_000),...(channel?[channel]:[])]);
    const sequence=waiting.sequence;
    try{
      const event=await request("apps/agent",{requestId:waiting.id},connection.token,signal);
      if(!signal.aborted&&current.current?.connection.token===connection.token)progress(event);
    }catch(e){
      if(channel?.aborted||work.current!==waiting||waiting.sequence!==sequence||current.current?.connection.token!==connection.token)return;
      if((e as {status?:number})?.status===404)progress({id:waiting.id,sequence:sequence+1,status:"failed",error:String(e)});
      else setReadError(String(e));
    }
  }
  async function send(){
    const started=current.current;
    if(!draft.trim()||work.current||!started?.item.agent)return;
    const {token,instanceId}=started.connection;
    const waiting:PendingTurn={instanceId,sequence:-1,controller:new AbortController()};
    work.current=waiting;setReadError("");
    const text=draft.trim();compose("");fail("");setPending(true);turns(rows=>[...rows,{question:text,answer:""}]);
    try{
      const {id}=await request("delivery/chat",{text},token,AbortSignal.any([waiting.controller.signal,AbortSignal.timeout(15_000)]));
      if(work.current!==waiting||current.current?.connection.instanceId!==instanceId)return;
      waiting.id=id;
      void syncWork(current.current.connection);
    }catch(e){
      if(work.current!==waiting)return;
      work.current=undefined;setPending(false);
      turns(rows=>rows.map((row,i)=>i===rows.length-1?{...row,answer:String(e),settled:true}:row));
    }
  }
  if(!active)return <main className="delivery-directory">
    <header><div>{brand?.logo&&<img src={brand.logo} alt=""/>}<strong>{brand?.name??"Pinory"}</strong></div>
      <button onClick={()=>void logout()}><LogOut size={16}/>{tr("signOut")}</button></header>
    <section>
      <h1>{busy||(!choices&&!error)?tr("openingApp"):choices?.length===1?choices[0]!.label:tr("chooseApp")}</h1>
      {choices?.length===0&&<p role="alert">{tr("deliveryEmpty")}</p>}
      {error&&<p role="alert">{error}</p>}
      <div className="delivery-choices">{choices?.map(item=><button key={item.projectId+":"+item.key}
        disabled={busy||!!item.error} onClick={()=>void open(item)}>
        {item.icon?<img alt="" width="56" height="56" src={item.icon}/>:<LayoutGrid size={36}/>}
        <strong>{item.label}</strong>
        {item.error&&<span>{errors[item.error]??tr("deliveryUnavailable")}</span>}
      </button>)}</div>
      {(error||choices?.some(item=>item.error)||choices?.length===0)&&<button onClick={()=>location.reload()}><RefreshCw size={16}/>{tr("retryLabel")}</button>}
      {brand?.help&&<a href={brand.help} rel="noreferrer" target="_blank">{tr("deliveryHelp")}</a>}
    </section>
  </main>;
  const {item,connection}=active;
  const refresh=()=>{if(canLeave()){leave();void open(item);}};
  return <main className="delivery-surface">
    <section className="delivery-app">
      <ReactAppHost connection={connection} projectId={item.projectId} projectPath="" displayName={item.label}
        exclusive active mobileImmersive agentPanel={item.agent} platform={matchMedia("(max-width: 760px)").matches?"mobile":"desktop"}
        runtime={connection.definition.runtime} presentation={connection.definition.presentation} menuOpen={menu}
        delivery={{switchText:tr("deliverySwitchApps"),signOutText:tr("signOut"),signOut:()=>void logout(),
          switchApps:choices&&choices.length>1?()=>{if(canLeave()){leave();fail("");}}:undefined}}
        onConnectionRecovered={(previous,next)=>{if(current.current?.connection.token===previous.token){current.current={item,connection:next};setActive(current.current);}}}
        onEventChannelReady={(ready,signal)=>void syncWork(ready,signal)}
        onInvalidated={reason=>{leave();fail(reason);}} onMenuOpen={setMenu} onAgentWork={progress}
        onChat={()=>showChat(item.agent)} onCompose={text=>{if(item.agent){compose(text);showChat(true);}}}
        onDetails={()=>showDetails(true)} onRefresh={refresh} onReload={refresh} onDirty={setDirty} dirty={dirty}
        onRequestDisplayMode={async()=>"fullscreen"}/>
    </section>
    {chat&&item.agent&&<aside className="delivery-chat">
      <header><strong>{tr("agent")}</strong><button onClick={()=>showChat(false)} title={tr("closeAction")}><X size={18}/></button></header>
      <div aria-live="polite">{history.map((row,i)=><section key={i}><strong>{row.question}</strong>{(row.answer||!row.settled)&&<p>{row.answer||"…"}</p>}</section>)}
        {error&&<p role="alert">{error}</p>}
        {readError&&<p role="alert">{readError} <button onClick={()=>void syncWork(connection)}>{tr("retryLabel")}</button></p>}</div>
      <form onSubmit={e=>{e.preventDefault();void send();}}><textarea value={draft} onChange={e=>compose(e.target.value)}
        aria-label={tr("message")} maxLength={32000}/><button disabled={pending||!draft.trim()} title={tr("send")}><ArrowUp size={18}/></button></form>
    </aside>}
    {details&&<div className="dialog-backdrop"><section className="dialog" role="dialog" aria-modal="true"><header className="dialog-header">
      <strong>{item.label} · {connection.definition.packageVersion}</strong><button onClick={()=>showDetails(false)} title={tr("closeAction")}><X size={18}/></button>
    </header></section></div>}
  </main>;
}
