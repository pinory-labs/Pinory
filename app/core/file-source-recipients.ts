import { findProject } from './project-store.ts';
import { workspaceShellPolicy } from './workspace-policy.ts';
import { controlPlane } from './control-plane/index.ts';
import { currentRequestIdentity } from './request-identity.ts';
import type { FileSourceRecipient, FileSourcePage } from '../../resources/extension-runtime/file-source-management.ts';

export type ShareRecipient = FileSourceRecipient;
export interface ShareRecipientDirectory {
  search(projectDir: string, query: string, page: FileSourcePage): Promise<{ recipients: ShareRecipient[]; nextCursor?: string }>;
  resolve(projectDir: string, recipientId: string): Promise<{ projectId: string; name: string } | undefined>;
}
let directory: ShareRecipientDirectory | undefined;
/** Trusted deployment integration only. Never supplied by an extension or project configuration. */
export function setShareRecipientDirectory(value: ShareRecipientDirectory | undefined) { directory = value; }
export async function shareRecipientPage(projectDir: string, query = '', page: FileSourcePage = {}) {
  const limit = page.limit ?? 100;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || query.length > 200 || (page.cursor?.length ?? 0) > 256) throw new Error('接收者查询无效');
  if (directory) {
    const result = await directory.search(projectDir, query, { ...page, limit });
    if (result.recipients.length > limit || result.recipients.some(item => !item.id || !item.name || !['project','account'].includes(item.kind)
      || workspaceShellPolicy().deploymentKind !== 'personal-local' && (item.kind !== 'account' || !item.id.startsWith('account:')))) throw new Error('账号共享目录返回了无效接收者');
    return result;
  }
  if (workspaceShellPolicy().deploymentKind !== 'personal-local') return { recipients: [] };
  const rows = controlPlane().projects.searchNames(query, { ownerId: currentRequestIdentity()?.userId, afterId: page.cursor, excludeId: controlPlane().projects.findByPath(projectDir)?.id, limit: limit + 1 });
  const recipients = rows.slice(0,limit).map(p => ({ id: 'project:' + p.id, name: p.name, kind: 'project' as const }));
  return { recipients, ...(rows.length > limit ? { nextCursor: rows[limit-1]!.id } : {}) };
}
export async function resolveShareRecipient(projectDir: string, id: string) {
  const managed = workspaceShellPolicy().deploymentKind !== 'personal-local';
  if (managed && !id.startsWith('account:')) throw new Error('账号共享只接受绑定的账号接收者');
  if (directory) return directory.resolve(projectDir, id);
  if (managed) throw new Error('账号共享目录尚未接入');
  const project = id.startsWith('project:') ? findProject(id.slice(8)) : undefined;
  const identity = currentRequestIdentity();
  if (!project || identity && controlPlane().projects.find(project.id)?.ownerId !== identity.userId) throw new Error('接收者不可用');
  return { projectId: project.id, name: project.name };
}
