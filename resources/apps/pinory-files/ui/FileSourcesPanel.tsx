import { useEffect, useRef, useState } from 'react';
import { fileUrl } from './client.ts';
import type { FileSourceManagementRequest, FileSourceManagementResult, FileSourceBrowsePage, FileSourceRecipient, ManagedFileSource } from '../../../extension-runtime/file-source-management.ts';

type Draft = { id?: string; revision?: number; name: string; path: string; recipients: Record<string, {name: string; access: 'read' | 'edit'}> };
export function FileSourcesPanel({ initialPath = '.', initialConnect=false, onClose }: { initialPath?: string; initialConnect?:boolean; onClose: () => void }) {
  const [sources,setSources]=useState<ManagedFileSource[]>([]),[next,setNext]=useState<string>(),[tab,setTab]=useState<'incoming'|'owned'|'servers'>(initialConnect?'servers':'incoming');
  const [canConnect,setCanConnect]=useState(false),[server,setServer]=useState<{id?:string;revision?:number;name:string;url:string;access:'read'|'edit';provider:string;secretId:string}|null>(initialConnect?{name:'',url:'https://',access:'read',provider:'local',secretId:''}:null);
  const [draft,setDraft]=useState<Draft|null>(null),[recipients,setRecipients]=useState<FileSourceRecipient[]>([]),[recipientNext,setRecipientNext]=useState<string>();
  const [query,setQuery]=useState(''),[browse,setBrowse]=useState<FileSourceBrowsePage|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[loading,setLoading]=useState(true);
  const owner=useRef<AbortController|null>(null),search=useRef<AbortController|null>(null),browsing=useRef<AbortController|null>(null),locked=useRef(false),close=useRef<HTMLButtonElement>(null);
  async function request(input: FileSourceManagementRequest, signal = owner.current?.signal) {
    const response=await fetch(fileUrl('sources'),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(input),signal});
    const result=await response.json(); if(!response.ok)throw new Error(result.error ?? '共享操作失败');
    return result as FileSourceManagementResult;
  }
  async function load(cursor?: string) {
    const result=await request({action:'list',cursor});if(owner.current?.signal.aborted)return;
    if(result.kind!=='sources')throw new Error('来源响应无效');
    setSources(previous=>cursor?[...previous,...result.sources]:result.sources);setNext(result.nextCursor);setCanConnect(result.canConnect===true);if(!result.canConnect)setServer(null);
  }
  useEffect(()=>{
    const previous=document.activeElement;
    const controller=new AbortController();owner.current=controller;close.current?.focus();
    void load().catch(e=>{if(!controller.signal.aborted)setError(String(e));}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return()=>{controller.abort();search.current?.abort();browsing.current?.abort();if(previous instanceof HTMLElement&&previous.isConnected)previous.focus();};
  },[]);
  useEffect(()=>{
    if(!draft)return;search.current?.abort();const controller=new AbortController();search.current=controller;
    const timer=setTimeout(()=>{void request({action:'recipients',query},controller.signal).then(result=>{
      if(controller.signal.aborted)return;if(result.kind!=='recipients')throw new Error('接收者响应无效');setRecipients(result.recipients);setRecipientNext(result.nextCursor);
    }).catch(e=>{if(!controller.signal.aborted)setError(String(e));});},200);
    return()=>{clearTimeout(timer);controller.abort();};
  },[query,Boolean(draft)]);
  function edit(source?: ManagedFileSource) {
    setError('');setBrowse(null);setQuery('');
    setDraft(source?{id:source.id,revision:source.revision,name:source.name,path:source.path,recipients:Object.fromEntries(source.recipients.map(r=>[r.id,{name:r.name,access:r.access}]))}:{name:'',path:initialPath.startsWith('pinory-share:')?'.':initialPath,recipients:{}});
  }
  async function change(input: FileSourceManagementRequest) {
    if(locked.current)return;locked.current=true;setBusy(true);setError('');
    try { const result=await request(input); if(owner.current?.signal.aborted)return;
      if(result.kind!=='sources')throw new Error('来源响应无效');
      setSources(result.sources);setNext(result.nextCursor);setDraft(null);setBrowse(null);setServer(null); }
    catch(e){if(!owner.current?.signal.aborted)setError(String(e));}
    finally{locked.current=false;if(!owner.current?.signal.aborted)setBusy(false);}
  }
  async function browseAt(path: string, cursor?: string) {
    browsing.current?.abort();const controller=new AbortController();browsing.current=controller;
    try{const result=await request({action:'browse',path,cursor},controller.signal);if(controller.signal.aborted)return;
      if(result.kind!=='browse')throw new Error('目录响应无效');setBrowse(previous=>cursor&&previous?.path===result.path?{...result,entries:[...previous.entries,...result.entries]}:result);
    }catch(e){if(!controller.signal.aborted)setError(String(e));}
  }
  async function moreRecipients() {
    try { const result=await request({action:'recipients',query,cursor:recipientNext});if(result.kind==='recipients'&&!owner.current?.signal.aborted){setRecipients(previous=>[...previous,...result.recipients]);setRecipientNext(result.nextCursor);} }
    catch(e){if(!owner.current?.signal.aborted)setError(String(e));}
  }
  const visible=sources.filter(source=>tab==='servers'?Boolean(source.connection):source.providerId==='pinory-local'&&(tab==='owned'?source.owned:!source.owned&&source.state!=='declined'));
  function editServer(source?:ManagedFileSource){setError('');setTab('servers');setServer(source?{id:source.id,revision:source.revision,name:source.name,url:source.connection!.url,access:source.access,provider:source.connection!.credentialRef?.provider??'local',secretId:source.connection!.credentialRef?.id??''}:{name:'',url:'https://',access:'read',provider:'local',secretId:''});}
  const names: Record<string,string>={pending:'待接收',accepted:'已接收',declined:'已拒绝'};
  return <div className="file-sources-overlay" onKeyDown={e=>{
    if(e.key==='Escape'){e.stopPropagation();onClose();return;}
    if(e.key==='Tab'){
      const items=[...e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex="0"]')].filter(item=>item.getClientRects().length);
      const first=items[0],last=items.at(-1);
      if(e.shiftKey&&document.activeElement===first){e.preventDefault();last?.focus();}
      else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first?.focus();}
    }
  }}>
    <section className="file-sources-panel" role="dialog" aria-modal="true" aria-label="共享文件与文件夹">
      <header><strong>{server?'连接服务器':draft?'共享设置':'共享文件与文件夹'}</strong><button ref={close} type="button" title="关闭" aria-label="关闭共享管理" onClick={onClose}>×</button></header>
      {error&&<p role="alert" className="file-sources-error">{error}</p>}
      {loading?<p role="status">正在载入…</p>:server?<form onSubmit={e=>{e.preventDefault();void change({action:'connect',id:server.id,revision:server.revision,name:server.name,url:server.url,access:server.access,...(server.secretId.trim()?{credentialRef:{source:'provider',provider:server.provider.trim(),id:server.secretId.trim()}}:{})});}}>
        <label>显示名称<input required maxLength={100} value={server.name} onChange={e=>setServer({...server,name:e.target.value})}/></label>
        <label>服务器地址<input required type="url" placeholder="smb://nas/documents/ 或 https://nas/documents/" value={server.url} onChange={e=>setServer({...server,url:e.target.value})}/></label>
        <label>访问方式<select aria-label="访问方式" value={server.access} onChange={e=>setServer({...server,access:e.target.value as 'read'|'edit'})}><option value="read">只读</option><option value="edit">可编辑</option></select></label>
        <details className="file-server-credential"><summary>使用保险库凭据</summary><label>凭据服务<input value={server.provider} onChange={e=>setServer({...server,provider:e.target.value})}/></label><label>凭据记录 ID<input autoComplete="off" value={server.secretId} onChange={e=>setServer({...server,secretId:e.target.value})}/></label><small>仅保存引用。用户名和密码由宿主在连接时从保险库取出。</small></details>
        <footer><button type="button" disabled={busy} onClick={()=>setServer(null)}>返回</button><button type="submit" disabled={busy||!canConnect}>{busy?'保存中…':'保存连接'}</button></footer>
      </form>:draft?<form onSubmit={e=>{e.preventDefault();void change({action:'save',id:draft.id,revision:draft.revision,name:draft.name,path:draft.path,recipients:Object.entries(draft.recipients).map(([id,value])=>({id,access:value.access}))});}}>
        <label>名称<input required maxLength={100} value={draft.name} onChange={e=>setDraft({...draft,name:e.target.value})}/></label>
        <label htmlFor="file-source-path">原件位置</label><span className="file-sources-path"><input id="file-source-path" required readOnly={Boolean(draft.id)} value={draft.path} onChange={e=>setDraft({...draft,path:e.target.value})}/>{!draft.id&&<button type="button" onClick={()=>void browseAt(draft.path)}>浏览</button>}</span>
        {browse&&<div className="file-sources-browser"><div><span>{browse.path}</span>{browse.parent!==null&&<button type="button" onClick={()=>void browseAt(browse.parent!)}>上一级</button>}<button type="button" onClick={()=>{setDraft({...draft,path:browse.path});setBrowse(null);}}>使用此文件夹</button></div>
          {browse.entries.map(entry=><div key={entry.path}><button type="button" onClick={()=>{setDraft({...draft,path:entry.path,name:draft.name||entry.name});setBrowse(null);}}>{entry.name}</button>{entry.directory&&<button type="button" onClick={()=>void browseAt(entry.path)}>打开</button>}</div>)}
          {browse.nextCursor&&<button type="button" onClick={()=>void browseAt(browse.path,browse.nextCursor)}>继续载入</button>}
        </div>}
        <fieldset disabled={busy}><legend>接收者</legend><input type="search" placeholder="搜索接收者" aria-label="搜索接收者" value={query} onChange={e=>setQuery(e.target.value)}/>
          <div className="file-sources-recipients">{recipients.map(recipient=><label key={recipient.id}><input type="checkbox" checked={Boolean(draft.recipients[recipient.id])} onChange={()=>{
            const selected={...draft.recipients};if(selected[recipient.id])delete selected[recipient.id];else selected[recipient.id]={name:recipient.name,access:'read'};setDraft({...draft,recipients:selected});
          }}/><span>{recipient.name}</span>{draft.recipients[recipient.id]&&<select aria-label={recipient.name+'访问权限'} value={draft.recipients[recipient.id]!.access} onChange={e=>setDraft({...draft,recipients:{...draft.recipients,[recipient.id]:{name:recipient.name,access:e.target.value as 'read'|'edit'}}})}><option value="read">只读</option><option value="edit">可编辑</option></select>}</label>)}
          {!recipients.length&&<p>没有匹配的接收者</p>}{recipientNext&&<button type="button" onClick={()=>void moreRecipients()}>更多接收者</button>}</div>
          {Object.entries(draft.recipients).filter(([id])=>!recipients.some(r=>r.id===id)).map(([id,value])=><label key={id}><input type="checkbox" checked onChange={()=>{const selected={...draft.recipients};delete selected[id];setDraft({...draft,recipients:selected});}}/>{value.name}</label>)}
        </fieldset>
        <footer><button type="button" disabled={busy} onClick={()=>setDraft(null)}>返回</button>{draft.id&&<button type="button" disabled={busy} onClick={()=>void change({action:'remove',id:draft.id!,revision:draft.revision!})}>停止共享</button>}<button type="submit" disabled={busy}>{busy?'保存中…':'保存'}</button></footer>
      </form>:<>
        <nav aria-label="共享分类"><button type="button" aria-pressed={tab==='incoming'} onClick={()=>setTab('incoming')}>收到的</button><button type="button" aria-pressed={tab==='owned'} onClick={()=>setTab('owned')}>我的共享</button><button type="button" aria-pressed={tab==='servers'} onClick={()=>setTab('servers')}>服务器</button>{tab==='servers'?canConnect&&<button type="button" onClick={()=>editServer()}>连接服务器…</button>:<button type="button" onClick={()=>edit()}>新建共享</button>}</nav>
        <div className="file-sources-list">{visible.map(source=><article key={source.id}><div><strong>{source.name}</strong><small>{source.connection?source.connection.url+' · '+(source.access==='edit'?'可编辑':'只读'):source.owned?source.path:source.origin.name+'的共享 · '+(source.access==='edit'?'可编辑':'只读')}</small>
          {source.owned&&source.recipients.map(recipient=><small key={recipient.id}>{recipient.name} · {names[recipient.state]}{recipient.state==='declined'&&<button type="button" disabled={busy} onClick={()=>void change({action:'reinvite',id:source.id,revision:source.revision,recipientId:recipient.id})}>重新邀请</button>}</small>)}</div>
          {source.connection?<><button type="button" disabled={busy||!canConnect} onClick={()=>editServer(source)}>设置</button><button type="button" disabled={busy} onClick={()=>void change({action:'disconnect',id:source.id,revision:source.revision})}>断开</button></>:source.owned?<button type="button" onClick={()=>edit(source)}>管理</button>:source.state==='pending'?<><button type="button" disabled={busy} onClick={()=>void change({action:'accept',id:source.id,revision:source.revision})}>接收</button><button type="button" disabled={busy} onClick={()=>void change({action:'decline',id:source.id,revision:source.revision})}>拒绝</button></>:<button type="button" disabled={busy} onClick={()=>void change({action:'decline',id:source.id,revision:source.revision})}>断开</button>}
        </article>)}{!visible.length&&<p>{tab==='servers'?(canConnect?'尚未连接服务器':'本机模式使用操作系统已经连接的目录'):tab==='owned'?'尚未共享文件或文件夹':'尚未收到共享'}</p>}{next&&<button type="button" onClick={()=>void load(next).catch(e=>setError(String(e)))}>继续载入</button>}</div>
      </>}
    </section>
  </div>;
}
