import { randomUUID } from 'node:crypto';
import { controlPlane } from './control-plane/index.ts';
import { readSecretRef, type SecretRef } from './secret-ref.ts';
import { readProjectRuntimeSettings } from './project-settings.ts';
import { createSharedFileReference, parseSharedFileReference } from '../../resources/extension-runtime/file-references.mjs';
import type { FileSourceManagementRequest, ManagedFileSource } from '../../resources/extension-runtime/file-source-management.ts';
import type { ProtocolCredential } from './system/file-protocol.ts';
import { revokeNativeFileSource, revokeNativeFileCredentialProvider } from './system/docker-native-sources.ts';
import { notifyFileSourcesChanged } from './file-source-events.ts';
import { fileServerAddress } from '../../resources/extension-runtime/file-server-address.ts';
import { fileSourceHostKey } from './system/file-source-trust.ts';

export type FileConnection = { id: string; projectId: string; name: string; url: string; access: 'read'|'edit'; credentialRef?: SecretRef; hostKey?: string; revision: number };
let credentialResolver: ((projectDir: string, reference: SecretRef, signal?: AbortSignal) => Promise<ProtocolCredential>) | undefined;
const credentialGenerations=new Map<string,number>();
const activeDownloads = new Map<AbortController, FileConnection>();
export function trackFileConnectionDownload(source: FileConnection, controller: AbortController) {
  activeDownloads.set(controller, source);
  return () => { activeDownloads.delete(controller); };
}
function stopDownloads(matches: (source: FileConnection) => boolean) {
  for (const [controller, source] of activeDownloads) {
    if (matches(source)) controller.abort(new Error('服务器连接或凭据已失效'));
  }
}
export function fileConnectionCredentialGeneration(provider:string){return credentialGenerations.get(provider)??0;}
/** Called by the existing Secret Provider invalidation hook. No vault contents,
 * filesystem scan or remote probe is needed to retire active credential holders. */
export function invalidateFileConnectionCredentials(provider:string){
  credentialGenerations.set(provider,fileConnectionCredentialGeneration(provider)+1);
  stopDownloads(source => source.credentialRef?.provider === provider);
  return revokeNativeFileCredentialProvider(provider);
}
/** Trusted host integration; no App may supply a resolver or secret value. */
export function setFileConnectionCredentialResolver(value: typeof credentialResolver) { credentialResolver = value; }
export async function fileConnectionCredential(projectDir: string, source: FileConnection, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (!source.credentialRef) return undefined;
  if (!credentialResolver) throw new Error('共享凭据服务未就绪');
  return credentialResolver(projectDir,source.credentialRef,signal);
}
function decode(row: Record<string, unknown>): FileConnection {
  return { id:String(row.id),projectId:String(row.project_id),name:String(row.name),url:String(row.url),
    access:row.access as 'read'|'edit',revision:Number(row.revision),...(row.credential_ref?{credentialRef:JSON.parse(String(row.credential_ref))}:{}),
    ...(row.host_key?{hostKey:String(row.host_key)}:{}) };
}
function projectId(projectDir: string) { const project=controlPlane().projects.findByPath(projectDir);if(!project)throw new Error('项目不存在');return project.id; }
/** Lookup and listing are indexed local metadata reads, never network probes. */
export function findFileConnection(projectDir: string, reference: string): FileConnection | undefined {
  const id=parseSharedFileReference(reference)?.id??reference;
  const row=controlPlane().database.sql.prepare('SELECT * FROM file_connections WHERE project_id=? AND id=?').get(projectId(projectDir),id);
  return row?decode(row):undefined;
}
export function listFileConnections(projectDir: string, page?: {offset:number;limit:number}): FileConnection[] {
  return controlPlane().database.sql.prepare('SELECT * FROM file_connections WHERE project_id=? ORDER BY id LIMIT ? OFFSET ?')
    .all(projectId(projectDir),page?.limit??-1,page?.offset??0).map(decode);
}
export function connectionMetadata(source: FileConnection): ManagedFileSource {
  const address=fileServerAddress(source.url);
  return {id:source.id,name:source.name,providerId:address.protocol,path:createSharedFileReference(source.id,''),type:'folder',owned:false,
    origin:{id:source.id,name:new URL(source.url).host+'（'+address.label+'）'},access:source.access,state:'accepted',revision:source.revision,recipients:[],
    connection:{url:source.url,...(source.credentialRef?{credentialRef:source.credentialRef}:{}),...(source.hostKey?{hostKey:source.hostKey}:{})}};
}
export function connectionLocations(projectDir: string) {
  return listFileConnections(projectDir).map(source=>({id:source.id,name:source.name,path:createSharedFileReference(source.id,''),type:'folder',
    access:source.access,originId:source.id,originName:new URL(source.url).host,protocol:fileServerAddress(source.url).label,availability:'unchecked' as const}));
}
export async function changeFileConnection(projectDir:string,input:Extract<FileSourceManagementRequest,{action:'connect'|'disconnect'}>) {
  const plane=controlPlane(),project=projectId(projectDir);let changed=false,id=input.id;
  plane.database.transaction(()=>{
    if(input.action==='disconnect') {
      const before=findFileConnection(projectDir,input.id);if(!before)return;
      if(before.revision!==input.revision)throw new Error('来源已变化，请刷新后重试');
      plane.database.sql.prepare('DELETE FROM file_connections WHERE id=? AND project_id=?').run(input.id,project);changed=true;
    } else {
      if(readProjectRuntimeSettings(projectDir).executionMode==='host-unrestricted')throw new Error('本机模式请使用系统已连接的目录；服务器连接由隔离系统管理');
      if(typeof input.url!=='string'||input.url.length>2048||typeof input.name!=='string'||!input.name.trim()||input.name.length>100||!['read','edit'].includes(input.access))throw new Error('服务器连接设置无效');
      const address=fileServerAddress(input.url),url=new URL(address.url);
      const credential=input.credentialRef===undefined?undefined:readSecretRef(input.credentialRef);
      if(input.credentialRef!==undefined&&!credential)throw new Error('保险库凭据引用无效');
      const hostKey=fileSourceHostKey(address,input.hostKey);
      if(address.protocol==='sftp'&&!credential)throw new Error('SFTP 需要选择保险库中的服务器账号凭据');
      const duplicate=plane.database.sql.prepare('SELECT * FROM file_connections WHERE project_id=? AND url=?').get(project,url.href);
      const before=input.id?findFileConnection(projectDir,input.id):duplicate?decode(duplicate):undefined;
      if(input.id&&!before)throw new Error('来源不存在');
      if(input.id&&before!.revision!==input.revision)throw new Error('来源已变化，请刷新后重试');
      const serialized=credential?JSON.stringify(credential):null;
      if(before&&before.name===input.name.trim()&&before.url===url.href&&before.access===input.access&&before.hostKey===hostKey&&JSON.stringify(before.credentialRef??null)===JSON.stringify(credential??null)){id=before.id;return;}
      if(!input.id&&before)throw new Error('服务器已经连接，请修改已有连接');
      id=before?.id??randomUUID();
      plane.database.sql.prepare(`INSERT INTO file_connections (id,project_id,name,url,access,credential_ref,revision,updated_at,host_key)
        VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,url=excluded.url,access=excluded.access,
        credential_ref=excluded.credential_ref,revision=excluded.revision,updated_at=excluded.updated_at,host_key=excluded.host_key`)
        .run(id,project,input.name.trim(),url.href,input.access,serialized,(before?.revision??0)+1,Date.now(),hostKey??null);changed=true;
    }
    if(changed)plane.database.audit('files.connection.'+input.action,id);
  });
  if(changed){
    stopDownloads(source => source.id === id && source.projectId === project);
    await revokeNativeFileSource(id!);notifyFileSourcesChanged([projectDir]);
  }
}
