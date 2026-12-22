import { basename, extname, join, resolve } from 'node:path';
import { existsSync, mkdirSync, renameSync, utimesSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { projectSessionDir, projectSessionTrashDir } from './paths.ts';
import { pathInside } from './security/resources.ts';
import { invalidateSessionPathCache, resolveSessionPath, getSessionEntries } from './session-reader.ts';
import { clearSessionReplayEvents } from './session-events.ts';
import { forgetSessionMetadata } from './session-metadata.ts';
import { forgetTranscript } from './transcript-index.ts';
import { invalidateSessionFile } from './session-store.ts';
import { pruneSessionTrash } from './session-trash.ts';
import { sessionLocation } from './session-location.ts';
import { inProjectAgent } from './project-agents.ts';
import { currentProjectAgent, withProjectAgent } from './agent-context.ts';
import { controlPlane } from './control-plane/index.ts';
import type { UiProject } from './types.ts';

/** Shared deletion path for normal chats and cooperation work records. */
export async function archiveSessionFile(sessionId:string,file:string,destroy?:()=>Promise<void>):Promise<string> {
  const path=resolve(file);
  const owner=sessionLocation(path),projectDir=owner?.projectDir??'';
  if(owner&&!currentProjectAgent(projectDir))return inProjectAgent(projectDir,owner.agentId,()=>archiveSessionFile(sessionId,file,destroy));
  if(!projectDir||!pathInside(projectSessionDir(projectDir),path)||!path.toLowerCase().endsWith('.jsonl')||!existsSync(path))throw new Error('会话文件无效');
  const archive = async () => {
  await forgetSessionMetadata(path);
  invalidateSessionFile(path);
  // Other sessions may still be appending. Never rewrite their history to
  // repair a parent link; the session list already treats missing parents as roots.
  const trashDir=projectSessionTrashDir(projectDir);
  mkdirSync(trashDir,{recursive:true});
  const name=basename(path),ext=extname(name);
  let target=join(trashDir,name);if(existsSync(target))target=join(trashDir,`${name.slice(0,-ext.length)}-${randomUUID()}${ext}`);
  const now=new Date();utimesSync(path,now,now);renameSync(path,target);
  forgetTranscript(path);
  clearSessionReplayEvents(sessionId);invalidateSessionPathCache(sessionId,projectDir);invalidateSessionPathCache(basename(path,'.jsonl'),projectDir);
  setTimeout(()=>{try{pruneSessionTrash(trashDir);}catch(error){console.warn('Could not prune session trash:',error);}},0).unref();return target;
  };
  const identity = currentProjectAgent(projectDir);
  if(identity?.projectId && existsSync(join(projectDir,'.pi','pinory','agent-state.sqlite'))) {
    const {collaborationManager}=await import('./collaboration.ts');
    return collaborationManager.deleteSourceSession(identity.projectId,identity.agentId,sessionId,async()=>{await destroy?.();},archive);
  }
  await destroy?.();
  return archive();
}

export async function archiveCooperationSession(project: UiProject, agentId: string, sessionId: string, taskId: string): Promise<void> {
  // The registration still owns its history after retirement. Only scope the
  // archive to that owner; starting work continues to require an active Agent.
  const owner = controlPlane().agents.find(project.id, agentId);
  if (!owner) throw new Error('找不到该工作会话所属 Agent 的项目登记');
  await withProjectAgent({ projectDir: project.path, projectId: owner.projectId, agentId: owner.id }, async () => {
    const file = await resolveSessionPath(sessionId, project.path);
    if (!file) return;
    const entries = await getSessionEntries(file);
    const owned = entries.some(entry => entry.type === 'custom' && entry.customType === 'pinory.collaboration'
      && (entry.data as { taskId?: string } | null)?.taskId === taskId);
    if (!owned) throw new Error('会话不属于这项合作，已保留');
    const { getRpcSession } = await import('./rpc-manager.ts');
    await archiveSessionFile(sessionId, file, async () => { await getRpcSession(sessionId)?.destroy(); });
  });
}
