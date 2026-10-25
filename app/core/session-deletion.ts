import { basename, extname, join, resolve } from 'node:path';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, utimesSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { sessionDir, sessionTrashDir } from './paths.ts';
import { pathInside, canonicalPath } from './security/resources.ts';
import { invalidateSessionPathCache, resolveSessionPath, getSessionEntries } from './session-reader.ts';
import { clearSessionReplayEvents } from './session-events.ts';
import { forgetSessionMetadata } from './session-metadata.ts';
import { pruneSessionTrash } from './session-trash.ts';

/** Shared deletion path for normal chats and cooperation work records. */
export async function archiveSessionFile(sessionId:string,file:string,destroy?:()=>Promise<void>) {
  const path=resolve(file);
  if(!pathInside(sessionDir,path)||!path.toLowerCase().endsWith('.jsonl')||!existsSync(path))throw new Error('会话文件无效');
  await destroy?.();
  await forgetSessionMetadata(path);
  let parentSession:string|undefined;
  try{const header=JSON.parse(readFileSync(path,'utf8').split(/\r?\n/,1)[0]!);if(header?.type==='session'&&typeof header.parentSession==='string')parentSession=header.parentSession;}catch{/* A damaged chat can still be removed. */}
  for(const item of readdirSync(sessionDir,{withFileTypes:true})) {
    if(!item.isFile()||!item.name.endsWith('.jsonl'))continue;
    const child=join(sessionDir,item.name);if(resolve(child)===path)continue;
    try{
      const lines=readFileSync(child,'utf8').split(/\r?\n/),entry=JSON.parse(lines[0]!);
      if(entry?.type!=='session'||typeof entry.parentSession!=='string'||canonicalPath(entry.parentSession)!==canonicalPath(path))continue;
      if(parentSession)entry.parentSession=parentSession;else delete entry.parentSession;
      lines[0]=JSON.stringify(entry);writeFileSync(child,lines.join('\n'));
    }catch{/* An unrelated damaged session must not prevent deletion. */}
  }
  mkdirSync(sessionTrashDir,{recursive:true});
  const name=basename(path),ext=extname(name);
  let target=join(sessionTrashDir,name);if(existsSync(target))target=join(sessionTrashDir,`${name.slice(0,-ext.length)}-${randomUUID()}${ext}`);
  const now=new Date();utimesSync(path,now,now);renameSync(path,target);
  clearSessionReplayEvents(sessionId);invalidateSessionPathCache(sessionId);invalidateSessionPathCache(basename(path,'.jsonl'));
  setTimeout(()=>{try{pruneSessionTrash(sessionTrashDir);}catch(error){console.warn('Could not prune session trash:',error);}},0).unref();return target;
}

export async function archiveCooperationSession(sessionId:string,taskId:string) {
  const file=await resolveSessionPath(sessionId);if(!file)return;
  const entries=await getSessionEntries(file);
  if(!entries.some(entry=>entry.type==='custom'&&entry.customType==='pinory.collaboration'&&(entry.data as {taskId?:string})?.taskId===taskId))throw new Error('会话不属于这项合作，已保留');
  const {getRpcSession}=await import('./rpc-manager.ts');
  await archiveSessionFile(sessionId,file,async()=>{await getRpcSession(sessionId)?.destroy();});
}
