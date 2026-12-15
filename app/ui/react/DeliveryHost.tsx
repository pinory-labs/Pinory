import { useEffect,useRef,useState } from "react";
import { ArrowUp, LayoutGrid, LogOut, RefreshCw, X } from "lucide-react";
import type { AppConnection } from "../../shared/apps";
import type { AuthStatus } from "../../shared/identity";
import { useInterfaceLanguage } from "../app/interface-language";
import { ReactAppHost } from "./ReactAppHost";
import { useManagedBrand } from "./managed-brand";
import "./delivery.css";

type Choice={key:string;projectId:string;agent:boolean;icon?:string;label:string;until?:number;error?:string};
type Active={item:Choice;connection:AppConnection};
type Turn={question:string;answer:string};
async function request(path:string,body?:unknown,token?:string,signal?:AbortSignal){
  const response=await fetch("/api/"+path,{method:body===undefined?"GET":"POST",cache:"no-store",signal,
    headers:{...(token&&{"X-Pinory-App-Connection":token}),...(body!==undefined&&{"Content-Type":"application/json"})},
    body:body===undefined?undefined:JSON.stringify(body)});
  if(response.status===401)location.replace("/");
  const value=await response.json();
  if(!response.ok)throw new Error(value.error??`HTTP ${response.status}`);
  return value;
}
const dispose=(connection:AppConnection)=>void request("apps/close",{},connection.token).catch(()=>{});
export default function DeliveryHost({status}:{status:AuthStatus}){
  const zh=useInterfaceLanguage().startsWith("zh");
  const tr=(en:string,cn:string)=>zh?cn:en;
  const brand=useManagedBrand(status);
  const [choices,setChoices]=useState<Choice[]>(),[active,setActive]=useState<Active>();
  const [busy,setBusy]=useState(false),[error,fail]=useState(""),[menu,setMenu]=useState(false);
  const [chat,showChat]=useState(false),[details,showDetails]=useState(false),[draft,compose]=useState("");
  const [history,turns]=useState<Turn[]>([]),[pending,setPending]=useState(false),[dirty,setDirty]=useState(false);
  const work=useRef<string|undefined>(undefined),current=useRef<Active|undefined>(undefined);
  const opening=useRef(0);
  const errors:Record<string,string>={
    missing:tr("App not installed","应用未安装"),disabled:tr("App disabled","应用已停用"),
    source:tr("Installation source changed","安装来源已变更"),project:tr("Project unavailable","项目不可用"),
    expired:tr("Access expired","应用或项目授权已到期"),incompatible:tr("App unavailable or incompatible","应用不可用或版本不兼容"),
  };
  function leave(){
    opening.current++;setBusy(false);
    if(current.current)dispose(current.current.connection);
    current.current=undefined;work.current=undefined;
    setActive(undefined);showChat(false);setPending(false);turns([]);compose("");showDetails(false);setMenu(false);setDirty(false);
  }
  const canLeave=()=>!dirty||confirm(tr("Discard unsaved changes?","放弃未保存的修改？"));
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
    return ()=>{controller.abort();opening.current++;if(current.current)dispose(current.current.connection);current.current=undefined;};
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
    if(!work.current||event.id!==work.current)return;
    if(["failed","completed","cancelled"].includes(String(event.status))){work.current=undefined;setPending(false);}
    const answer=String(event.error||event.text||"");
    if(answer)turns(rows=>rows.map((row,i)=>i===rows.length-1?{...row,answer}:row));
  }
  async function send(){
    if(!draft.trim()||pending||!active?.item.agent)return;
    const token=active.connection.token;
    const text=draft.trim();compose("");fail("");setPending(true);turns(rows=>[...rows,{question:text,answer:""}]);
    try{
      const {id}=await request("delivery/chat",{text},token);
      if(current.current?.connection.token!==token)return;
      work.current=id;
      progress(await request("apps/agent",{requestId:id},token));
    }catch(e){
      if(current.current?.connection.token!==token)return;
      work.current=undefined;setPending(false);
      turns(rows=>rows.map((row,i)=>i===rows.length-1?{...row,answer:String(e)}:row));
    }
  }
  if(!active)return <main className="delivery-directory">
    <header><div>{brand?.logo&&<img src={brand.logo} alt=""/>}<strong>{brand?.name??"Pinory"}</strong></div>
      <button onClick={()=>void logout()}><LogOut size={16}/>{tr("Sign out","退出登录")}</button></header>
    <section>
      <h1>{busy||(!choices&&!error)?tr("Opening…","正在打开…"):choices?.length===1?choices[0]!.label:tr("Choose an app","选择应用")}</h1>
      {choices?.length===0&&<p role="alert">{tr("No apps available. Contact your administrator.","暂无可用应用，请联系管理员。")}</p>}
      {error&&<p role="alert">{error}</p>}
      <div className="delivery-choices">{choices?.map(item=><button key={item.projectId+":"+item.key}
        disabled={busy||!!item.error} onClick={()=>void open(item)}>
        {item.icon?<img alt="" width="56" height="56" src={item.icon}/>:<LayoutGrid size={36}/>}
        <strong>{item.label}</strong>
        {item.error&&<span>{errors[item.error]}</span>}
      </button>)}</div>
      {(error||choices?.some(item=>item.error)||choices?.length===0)&&<button onClick={()=>location.reload()}><RefreshCw size={16}/>{tr("Retry","重试")}</button>}
      {brand?.help&&<a href={brand.help} rel="noreferrer" target="_blank">{tr("Help","帮助")}</a>}
    </section>
  </main>;
  const {item,connection}=active;
  const refresh=()=>{if(canLeave()){leave();void open(item);}};
  return <main className="delivery-surface">
    <section className="delivery-app">
      <ReactAppHost connection={connection} projectId={item.projectId} projectPath="" displayName={item.label}
        exclusive active mobileImmersive agentPanel={item.agent} platform={matchMedia("(max-width: 760px)").matches?"mobile":"desktop"}
        runtime={connection.definition.runtime} presentation={connection.definition.presentation} menuOpen={menu}
        delivery={{switchText:tr("Switch apps","切换应用"),signOutText:tr("Sign out","退出登录"),signOut:()=>void logout(),
          switchApps:choices&&choices.length>1?()=>{if(canLeave()){leave();fail("");}}:undefined}}
        onConnectionRecovered={(_,next)=>{current.current={item,connection:next};setActive(current.current);}}
        onInvalidated={reason=>{leave();fail(reason);}} onMenuOpen={setMenu} onAgentWork={progress}
        onChat={()=>showChat(item.agent)} onCompose={text=>{if(item.agent){compose(text);showChat(true);}}}
        onDetails={()=>showDetails(true)} onRefresh={refresh} onReload={refresh} onDirty={setDirty} dirty={dirty}
        onRequestDisplayMode={async()=>"fullscreen"}/>
    </section>
    {chat&&item.agent&&<aside className="delivery-chat">
      <header><strong>Agent</strong><button onClick={()=>showChat(false)} title={tr("Close","关闭")}><X size={18}/></button></header>
      <div aria-live="polite">{history.map((row,i)=><section key={i}><strong>{row.question}</strong><p>{row.answer||"…"}</p></section>)}
        {error&&<p role="alert">{error}</p>}</div>
      <form onSubmit={e=>{e.preventDefault();void send();}}><textarea value={draft} onChange={e=>compose(e.target.value)}
        aria-label={tr("Message","消息")} maxLength={32000}/><button disabled={pending||!draft.trim()} title={tr("Send","发送")}><ArrowUp size={18}/></button></form>
    </aside>}
    {details&&<div className="dialog-backdrop"><section className="dialog" role="dialog" aria-modal="true"><header className="dialog-header">
      <strong>{item.label} · {connection.definition.packageVersion}</strong><button onClick={()=>showDetails(false)} title={tr("Close","关闭")}><X size={18}/></button>
    </header></section></div>}
  </main>;
}
