import { basename, dirname, extname, join, resolve } from 'node:path';
import { existsSync, mkdirSync, renameSync, utimesSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { projectSessionDir, projectSessionTrashDir } from './paths.ts';
import { pathInside } from './security/resources.ts';
import { invalidateSessionPathCache, resolveSessionPath, getSessionEntries } from './session-reader.ts';
import { clearSessionReplayEvents } from './session-events.ts';
import { forgetSessionMetadata } from './session-metadata.ts';
import { pruneSessionTrash } from './session-trash.ts';

/** Shared deletion path for normal chats and cooperation work records. */
export async function archiveSessionFile(sessionId:string,file:string,destroy?:()=>Promise<void>) {
  const path=resolve(file);
  const directory=dirname(path), projectDir=basename(directory)==='sessions'&&basename(dirname(directory))==='.pi'?dirname(dirname(directory)):'';
  if(!projectDir||!pathInside(projectSessionDir(projectDir),path)||!path.toLowerCase().endsWith('.jsonl')||!existsSync(path))throw new Error('会话文件无效');
  await destroy?.();
  await forgetSessionMetadata(path);
  // Other sessions may still be appending. Never rewrite their history to
  // repair a parent link; the session list already treats missing parents as roots.
  const trashDir=projectSessionTrashDir(projectDir);
  mkdirSync(trashDir,{recursive:true});
  const name=basename(path),ext=extname(name);
  let target=join(trashDir,name);if(existsSync(target))target=join(trashDir,`${name.slice(0,-ext.length)}-${randomUUID()}${ext}`);
  const now=new Date();utimesSync(path,now,now);renameSync(path,target);
  clearSessionReplayEvents(sessionId);invalidateSessionPathCache(sessionId,projectDir);invalidateSessionPathCache(basename(path,'.jsonl'),projectDir);
  setTimeout(()=>{try{pruneSessionTrash(trashDir);}catch(error){console.warn('Could not prune session trash:',error);}},0).unref();return target;
}

export async function archiveCooperationSession(sessionId:string,taskId:string,projectDir:string) {
  const file=await resolveSessionPath(sessionId,projectDir);if(!file)return;
  const entries=await getSessionEntries(file);
  if(!entries.some(entry=>entry.type==='custom'&&entry.customType==='pinory.collaboration'&&(entry.data as {taskId?:string})?.taskId===taskId))throw new Error('会话不属于这项合作，已保留');
  const {getRpcSession}=await import('./rpc-manager.ts');
  await archiveSessionFile(sessionId,file,async()=>{await getRpcSession(sessionId)?.destroy();});
}
