import { language } from "./language";
import { useEffect, useRef, useState } from 'react';
import { fileUrl } from './client.ts';
import type { FileSourceManagementRequest, FileSourceManagementResult, FileSourceBrowsePage, FileSourceRecipient, ManagedFileSource } from '../../../extension-runtime/file-source-management.ts';

type Draft = { id?: string; revision?: number; name: string; path: string; recipients: Record<string, {name: string; access: 'read' | 'edit'}> };
export function FileSourcesPanel({ initialPath = '.', initialConnect=false, onClose }: { initialPath?: string; initialConnect?:boolean; onClose: () => void }) {
  const text = language.useText();
  const [sources,setSources]=useState<ManagedFileSource[]>([]),[next,setNext]=useState<string>(),[tab,setTab]=useState<'incoming'|'owned'|'servers'>(initialConnect?'servers':'incoming');
  const [canConnect,setCanConnect]=useState(false),[server,setServer]=useState<{id?:string;revision?:number;name:string;url:string;access:'read'|'edit';provider:string;secretId:string;hostKey?:string}|null>(initialConnect?{name:'',url:'https://',access:'read',provider:'local',secretId:''}:null);
  const [draft,setDraft]=useState<Draft|null>(null),[recipients,setRecipients]=useState<FileSourceRecipient[]>([]),[recipientNext,setRecipientNext]=useState<string>();
  const [query,setQuery]=useState(''),[browse,setBrowse]=useState<FileSourceBrowsePage|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[loading,setLoading]=useState(true);
  const owner=useRef<AbortController|null>(null),search=useRef<AbortController|null>(null),browsing=useRef<AbortController|null>(null),locked=useRef(false),close=useRef<HTMLButtonElement>(null);
  async function request(input: FileSourceManagementRequest, signal = owner.current?.signal) {
    const response=await fetch(fileUrl('sources'),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(input),signal});
    const result=await response.json(); if(!response.ok)throw new Error(result.error ?? text("shareActionFailed"));
    return result as FileSourceManagementResult;
  }
  async function load(cursor?: string) {
    const result=await request({action:'list',cursor});if(owner.current?.signal.aborted)return;
    if(result.kind!=='sources')throw new Error(text("invalidSourcesReply"));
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
      if(controller.signal.aborted)return;if(result.kind!=='recipients')throw new Error(text("invalidRecipientsReply"));setRecipients(result.recipients);setRecipientNext(result.nextCursor);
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
      if(result.kind!=='sources')throw new Error(text("invalidSourcesReply"));
      setSources(result.sources);setNext(result.nextCursor);setDraft(null);setBrowse(null);setServer(null); }
    catch(e){if(!owner.current?.signal.aborted)setError(String(e));}
    finally{locked.current=false;if(!owner.current?.signal.aborted)setBusy(false);}
  }
  async function browseAt(path: string, cursor?: string) {
    browsing.current?.abort();const controller=new AbortController();browsing.current=controller;
    try{const result=await request({action:'browse',path,cursor},controller.signal);if(controller.signal.aborted)return;
      if(result.kind!=='browse')throw new Error(text("invalidDirectoryReply"));setBrowse(previous=>cursor&&previous?.path===result.path?{...result,entries:[...previous.entries,...result.entries]}:result);
    }catch(e){if(!controller.signal.aborted)setError(String(e));}
  }
  async function moreRecipients() {
    try { const result=await request({action:'recipients',query,cursor:recipientNext});if(result.kind==='recipients'&&!owner.current?.signal.aborted){setRecipients(previous=>[...previous,...result.recipients]);setRecipientNext(result.nextCursor);} }
    catch(e){if(!owner.current?.signal.aborted)setError(String(e));}
  }
  const visible=sources.filter(source=>tab==='servers'?Boolean(source.connection):source.providerId==='pinory-local'&&(tab==='owned'?source.owned:!source.owned&&source.state!=='declined'));
  function editServer(source?:ManagedFileSource){setError('');setTab('servers');setServer(source?{id:source.id,revision:source.revision,name:source.name,url:source.connection!.url,access:source.access,provider:source.connection!.credentialRef?.provider??'local',secretId:source.connection!.credentialRef?.id??'',hostKey:source.connection!.hostKey}:{name:'',url:'https://',access:'read',provider:'local',secretId:''});}
  const sftp = /^sftp:/i.test(server?.url ?? '');
  const names: Record<string,string>={pending:text("pendingReceipt"),accepted:text("accepted"),declined:text("declined")};
  return <div className="file-sources-overlay" onKeyDown={e=>{
    if(e.key==='Escape'){e.stopPropagation();onClose();return;}
    if(e.key==='Tab'){
      const items=[...e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex="0"]')].filter(item=>item.getClientRects().length);
      const first=items[0],last=items.at(-1);
      if(e.shiftKey&&document.activeElement===first){e.preventDefault();last?.focus();}
      else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first?.focus();}
    }
  }}>
    <section className="file-sources-panel" role="dialog" aria-modal="true" aria-label={text("shareFilesAndFolders")}>
      <header><strong>{server?text("connectServer"):draft?text("sharingSettings"):text("shareFilesAndFolders")}</strong><button ref={close} type="button" title={text("close")} aria-label={text("closeSharing")} onClick={onClose}>×</button></header>
      {error&&<p role="alert" className="file-sources-error">{error}</p>}
      {loading?<p role="status">{text("loading")}</p>:server?<form onSubmit={e=>{e.preventDefault();void change({action:'connect',id:server.id,revision:server.revision,name:server.name,url:server.url,access:server.access,...(sftp?{hostKey:server.hostKey?.trim()}:{}),...(server.secretId.trim()?{credentialRef:{source:'provider',provider:server.provider.trim(),id:server.secretId.trim()}}:{})});}}>
        <label>{text("displayName")}<input required maxLength={100} value={server.name} onChange={e=>setServer({...server,name:e.target.value})}/></label>
        <label>{text("serverAddress")}<input required type="url" placeholder={text("serverAddressExamples")} value={server.url} onChange={e=>setServer({...server,url:e.target.value})}/></label>
        {sftp&&<><label>{text("sshHostKey")}<input required maxLength={8192} value={server.hostKey??''} onChange={e=>setServer({...server,hostKey:e.target.value})}/></label><small>{text("sshHostKeyHint")}</small></>}
        <label>{text("accessMode")}<select aria-label={text("accessMode")} value={server.access} onChange={e=>setServer({...server,access:e.target.value as 'read'|'edit'})}><option value="read">{text("readOnly")}</option><option value="edit">{text("editable")}</option></select></label>
        <details key={String(sftp)} open={sftp||undefined} className="file-server-credential"><summary>{text("useVaultCredential")}</summary><label>{text("credentialProvider")}<input required={sftp} value={server.provider} onChange={e=>setServer({...server,provider:e.target.value})}/></label><label>{text("credentialId")}<input required={sftp} autoComplete="off" value={server.secretId} onChange={e=>setServer({...server,secretId:e.target.value})}/></label><small>{text("credentialReferenceHint")}</small></details>
        <footer><button type="button" disabled={busy} onClick={()=>setServer(null)}>{text("back")}</button><button type="submit" disabled={busy||!canConnect}>{busy?text("saving"):text("saveConnection")}</button></footer>
      </form>:draft?<form onSubmit={e=>{e.preventDefault();void change({action:'save',id:draft.id,revision:draft.revision,name:draft.name,path:draft.path,recipients:Object.entries(draft.recipients).map(([id,value])=>({id,access:value.access}))});}}>
        <label>{text("name")}<input required maxLength={100} value={draft.name} onChange={e=>setDraft({...draft,name:e.target.value})}/></label>
        <label htmlFor="file-source-path">{text("originalLocation")}</label><span className="file-sources-path"><input id="file-source-path" required readOnly={Boolean(draft.id)} value={draft.path} onChange={e=>setDraft({...draft,path:e.target.value})}/>{!draft.id&&<button type="button" onClick={()=>void browseAt(draft.path)}>{text("browse")}</button>}</span>
        {browse&&<div className="file-sources-browser"><div><span>{browse.path}</span>{browse.parent!==null&&<button type="button" onClick={()=>void browseAt(browse.parent!)}>{text("parentDirectory")}</button>}<button type="button" onClick={()=>{setDraft({...draft,path:browse.path});setBrowse(null);}}>{text("useFolder")}</button></div>
          {browse.entries.map(entry=><div key={entry.path}><button type="button" onClick={()=>{setDraft({...draft,path:entry.path,name:draft.name||entry.name});setBrowse(null);}}>{entry.name}</button>{entry.directory&&<button type="button" onClick={()=>void browseAt(entry.path)}>{text("open")}</button>}</div>)}
          {browse.nextCursor&&<button type="button" onClick={()=>void browseAt(browse.path,browse.nextCursor)}>{text("continueLoading")}</button>}
        </div>}
        <fieldset disabled={busy}><legend>{text("recipients")}</legend><input type="search" placeholder={text("searchRecipients")} aria-label={text("searchRecipients")} value={query} onChange={e=>setQuery(e.target.value)}/>
          <div className="file-sources-recipients">{recipients.map(recipient=><label key={recipient.id}><input type="checkbox" checked={Boolean(draft.recipients[recipient.id])} onChange={()=>{
            const selected={...draft.recipients};if(selected[recipient.id])delete selected[recipient.id];else selected[recipient.id]={name:recipient.name,access:'read'};setDraft({...draft,recipients:selected});
          }}/><span>{recipient.name}</span>{draft.recipients[recipient.id]&&<select aria-label={text("recipientAccess", { name: recipient.name })} value={draft.recipients[recipient.id]!.access} onChange={e=>setDraft({...draft,recipients:{...draft.recipients,[recipient.id]:{name:recipient.name,access:e.target.value as 'read'|'edit'}}})}><option value="read">{text("readOnly")}</option><option value="edit">{text("editable")}</option></select>}</label>)}
          {!recipients.length&&<p>{text("noMatchingRecipients")}</p>}{recipientNext&&<button type="button" onClick={()=>void moreRecipients()}>{text("moreRecipients")}</button>}</div>
          {Object.entries(draft.recipients).filter(([id])=>!recipients.some(r=>r.id===id)).map(([id,value])=><label key={id}><input type="checkbox" checked onChange={()=>{const selected={...draft.recipients};delete selected[id];setDraft({...draft,recipients:selected});}}/>{value.name}</label>)}
        </fieldset>
        <footer><button type="button" disabled={busy} onClick={()=>setDraft(null)}>{text("back")}</button>{draft.id&&<button type="button" disabled={busy} onClick={()=>void change({action:'remove',id:draft.id!,revision:draft.revision!})}>{text("stopSharing")}</button>}<button type="submit" disabled={busy}>{busy?text("saving"):text("save")}</button></footer>
      </form>:<>
        <nav aria-label={text("sharingCategories")}><button type="button" aria-pressed={tab==='incoming'} onClick={()=>setTab('incoming')}>{text("incomingShares")}</button><button type="button" aria-pressed={tab==='owned'} onClick={()=>setTab('owned')}>{text("ownedShares")}</button><button type="button" aria-pressed={tab==='servers'} onClick={()=>setTab('servers')}>{text("servers")}</button>{tab==='servers'?canConnect&&<button type="button" onClick={()=>editServer()}>{text("connectServerAction")}</button>:<button type="button" onClick={()=>edit()}>{text("newShare")}</button>}</nav>
        <div className="file-sources-list">{visible.map(source=><article key={source.id}><div><strong>{source.name}</strong><small>{source.connection?source.connection.url+' · '+(source.access==='edit'?text("editable"):text("readOnly")):source.owned?source.path:text("sharedByAccess",{name:source.origin.name,access:text(source.access==='edit'?"editable":"readOnly")})}</small>
          {source.owned&&source.recipients.map(recipient=><small key={recipient.id}>{recipient.name} · {names[recipient.state]}{recipient.state==='declined'&&<button type="button" disabled={busy} onClick={()=>void change({action:'reinvite',id:source.id,revision:source.revision,recipientId:recipient.id})}>{text("inviteAgain")}</button>}</small>)}</div>
          {source.connection?<><button type="button" disabled={busy||!canConnect} onClick={()=>editServer(source)}>{text("settings")}</button><button type="button" disabled={busy} onClick={()=>void change({action:'disconnect',id:source.id,revision:source.revision})}>{text("disconnect")}</button></>:source.owned?<button type="button" onClick={()=>edit(source)}>{text("manage")}</button>:source.state==='pending'?<><button type="button" disabled={busy} onClick={()=>void change({action:'accept',id:source.id,revision:source.revision})}>{text("accept")}</button><button type="button" disabled={busy} onClick={()=>void change({action:'decline',id:source.id,revision:source.revision})}>{text("decline")}</button></>:<button type="button" disabled={busy} onClick={()=>void change({action:'decline',id:source.id,revision:source.revision})}>{text("disconnect")}</button>}
        </article>)}{!visible.length&&<p>{tab==='servers'?(canConnect?text("noConnectedServers"):text("localSourcesHint")):tab==='owned'?text("noOwnedShares"):text("noIncomingShares")}</p>}{next&&<button type="button" onClick={()=>void load(next).catch(e=>setError(String(e)))}>{text("continueLoading")}</button>}</div>
      </>}
    </section>
  </div>;
}
