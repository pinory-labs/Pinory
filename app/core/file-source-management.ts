import { relative, dirname, join } from 'node:path';
import { realpath } from 'node:fs/promises';
import { pathKey } from './path-utils.ts';
import { workspaceAccess } from './workspace-access.ts';
import { findProject } from './project-store.ts';
import { controlPlane } from './control-plane/index.ts';
import { readProjectRuntimeSettings } from './project-settings.ts';
import { canonicalPath, pathInside } from './security/resources.ts';
import { serverFilePath } from '../../resources/extension-runtime/server-files.ts';
import { createSharedFileReference } from '../../resources/extension-runtime/file-references.mjs';
import { projectRelativePath } from '../../resources/extension-runtime/project-paths.mjs';
import { resolveShareRecipient, shareRecipientPage } from './file-source-recipients.ts';
import { notifyFileSourcesChanged } from './file-source-events.ts';
import type { FileSourceMutation, ManagedFileSource, FileSourceManagementRequest, FileSourceManagementResult, FileSourcePage } from '../../resources/extension-runtime/file-source-management.ts';
import type { ExecutionRequest } from './execution-policy.ts';
import { nativeFilesystem } from './security/native-filesystem.ts';
import { currentSecurityContext } from './security/context.ts';
import { revokeNativeFileSource } from './system/docker-native-sources.ts';
import { changeFileConnection, connectionMetadata, listFileConnections } from './file-connections.ts';

/** The same guard is used by bound extension transports and extension-origin Agent calls. */
export async function manageAuthorizedFileSources(projectDir: string, input: FileSourceManagementRequest, authorize: (request: ExecutionRequest) => Promise<unknown>, identity: Partial<ExecutionRequest> = {}) {
  await authorize({...identity,projectDir,source:identity.source??'pi',capability:'file-sharing',resource:identity.extensionId,operation:'files.sources'});
  if(input?.action==='save'||input?.action==='browse')await authorize({...identity,projectDir,source:identity.source??'pi',capability:'file-read',resourceKind:'path',resource:serverFilePath(projectDir,input.path),operation:'files.sources.'+input.action});
  return manageFileSources(projectDir,input);
}

/** Indexed metadata only. No remote I/O or global project directory in this response. */
export function listFileSources(projectDir: string, page?: { offset: number; limit: number }) {
  const current = controlPlane().projects.findByPath(projectDir);
  const currentKey=pathKey(projectDir),origins=new Map<string,string>();
  const sources: ManagedFileSource[] = workspaceAccess.list(projectDir, page).map(source => {
    const mine = source.ownerProjectId === current?.id;
    const member = source.participants.find(p => pathKey(p.projectPath) === currentKey)!;
    const owner=source.ownerProjectId!;
    if(!origins.has(owner))origins.set(owner,findProject(owner)?.name??'来源项目');
    return { id: source.id, name: source.name, providerId: 'pinory-local',
      path: mine ? projectRelativePath(projectDir, source.path) ?? source.path : createSharedFileReference(source.id, ''),
      type: source.type, owned: mine, origin: { id: owner, name: origins.get(owner)! },
      access: mine ? 'edit' : member.access, state: mine ? 'accepted' : member.state, revision: source.revision,
      recipients: mine ? source.participants.filter(p => p.projectId !== current?.id).map(p => ({ id: p.recipientId!, name: p.recipientName ?? '接收者', access: p.access, state: p.state })) : [] };
  });
  return { sources };
}
export async function changeFileSource(projectDir: string, input: FileSourceMutation) {
  const before=input.id?controlPlane().shares.find(input.id)?.resource:undefined;
  const result=await mutateFileSource(projectDir,input);
  const after=result ?? (input.id?controlPlane().shares.find(input.id)?.resource:undefined);
  if(before?.revision!==after?.revision){
    if(input.id)nativeFilesystem.invalidateSource('share:'+input.id);
    if(input.id)await revokeNativeFileSource(input.id);
    notifyFileSourcesChanged([projectDir,...(before?.participants??[]).map(p=>p.projectPath),...(after?.participants??[]).map(p=>p.projectPath)]);
  }
  return result;
}
async function mutateFileSource(projectDir: string, input: FileSourceMutation) {
  if (input.action === 'reinvite') return workspaceAccess.reinvite(projectDir, input.id, input.revision, input.recipientId);
  if (input.action === 'remove') return workspaceAccess.remove(projectDir, input.id, input.revision);
  if (input.action === 'accept' || input.action === 'decline') return workspaceAccess.respond(projectDir, input.id, input.revision, input.action === 'accept' ? 'accepted' : 'declined');
  if (input.action !== 'save' || !Array.isArray(input.recipients) || input.recipients.length > 100) throw new Error('共享设置无效');
  if (typeof input.path !== 'string' || input.path.startsWith('pinory-share:')) throw new Error('不能转分享接收到的共享来源');
  const path = serverFilePath(projectDir, input.path), resolvedPath = canonicalPath(path);
  if ([path, resolvedPath].some(value => value.split(/[\\/]/).some(part => ['.pi', '.git'].includes(part.toLowerCase())))) throw new Error('不能分享系统内部目录');
  const project = controlPlane().projects.findByPath(projectDir);
  if (!project) throw new Error('项目不存在');
  if (readProjectRuntimeSettings(projectDir).executionMode !== 'host-unrestricted' && !pathInside(canonicalPath(projectDir), resolvedPath)) throw new Error('隔离项目只能分享项目内原件');
  const participants = await Promise.all(input.recipients.map(async member => {
    if (!member || typeof member.id !== 'string' || !['read','edit'].includes(member.access)) throw new Error('接收者无效');
    const binding = await resolveShareRecipient(projectDir, member.id);
    const target = binding && findProject(binding.projectId);
    if (!target || target.id === project.id) throw new Error('接收者不可用');
    return { projectId: target.id, projectPath: target.path, access: member.access, recipientId: member.id, recipientName: binding!.name };
  }));
  return workspaceAccess.save(projectDir, { id: input.id, revision: input.revision, name: input.name, path,
    participants: [{ projectId: project.id, projectPath: project.path, access: 'edit' }, ...participants] });
}

/** Generic source management; authorization belongs to the bound Host API or trusted user/Agent entry. */
export async function manageFileSources(projectDir: string, input: FileSourceManagementRequest): Promise<FileSourceManagementResult> {
  if (!input || typeof input !== 'object') throw new Error('来源请求无效');
  if (input.action === 'recipients') return { kind: 'recipients', ...await shareRecipientPage(projectDir, input.query, input) };
  if (input.action === 'browse') return { kind: 'browse', ...await browseFileSource(projectDir, input.path, input) };
  if(input.action==='connect'||input.action==='disconnect')await changeFileConnection(projectDir,input);
  else if (input.action !== 'list') await changeFileSource(projectDir, input);
  const page = input.action === 'list' ? sourcePage(input) : { offset: 0, limit: 100 };
  const localCount=Number(controlPlane().database.sql.prepare('SELECT count(*) AS n FROM shares WHERE id IN (SELECT id FROM shares WHERE owner_id=? UNION SELECT share_id FROM share_participants WHERE project_id=?)').get(controlPlane().projects.findByPath(projectDir)?.id??'',controlPlane().projects.findByPath(projectDir)?.id??'')!.n);
  const result = listFileSources(projectDir, { offset: page.offset, limit: page.limit + 1 });
  if(result.sources.length<page.limit+1)result.sources.push(...listFileConnections(projectDir,{offset:Math.max(0,page.offset-localCount),limit:page.limit+1-result.sources.length}).map(connectionMetadata));
  return { kind: 'sources', sources: result.sources.slice(0, page.limit), canConnect:readProjectRuntimeSettings(projectDir).executionMode!=='host-unrestricted', ...(result.sources.length > page.limit ? { nextCursor: String(page.offset + page.limit) } : {}) };
}
function sourcePage(input: FileSourcePage) {
  const offset = Number(input.cursor ?? 0), limit = input.limit ?? 100;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1000000 || !Number.isSafeInteger(limit) || limit < 1 || limit > 200) throw new Error('来源分页无效');
  return { offset, limit };
}
export async function browseFileSource(projectDir: string, value: string, input: FileSourcePage = {}) {
  const path = serverFilePath(projectDir, value);
  const [root, resolved] = await Promise.all([realpath(projectDir), realpath(path)]);
  const inside = pathInside(root, resolved);
  if (!inside && readProjectRuntimeSettings(projectDir).executionMode !== 'host-unrestricted') throw new Error('目录超出当前项目');
  if ([path, resolved].some(item => item.split(/[\\/]/).some(part => ['.pi','.git'].includes(part.toLowerCase())))) throw new Error('不能分享系统内部目录');
  const display = (item: string) => pathInside(root, item) ? relative(root,item).replaceAll('\\','/') || '.' : item;
  const limit = input.limit ?? 100;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200 || input.cursor !== undefined && typeof input.cursor !== 'string') throw new Error('来源分页无效');
  const context = currentSecurityContext();
  const page = await nativeFilesystem.read({ path: resolved, cursor: input.cursor, limit, showHidden: true, excludeNames: ['.pi','.git'],
    owner: JSON.stringify(['source-browse',pathKey(projectDir),context?.sessionId,context?.appConnectionId,context?.chain]),
    source: inside ? 'project:' + pathKey(projectDir) : 'directory:' + pathKey(resolved), local: inside, signal: context?.signal });
  return { path: display(resolved), parent: inside && resolved === root ? null : display(dirname(resolved)),
    entries: page.entries.map(entry => ({ name: entry.name, path: display(join(resolved,entry.name)), directory: entry.directory })),
    ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}) };
}
