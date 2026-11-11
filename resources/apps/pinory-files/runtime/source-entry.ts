import { extname } from 'node:path';
import type { PinoryHostApi } from '../../../extension-runtime/pinory-host.ts';
import type { WorkspaceFileStat } from '../../../extension-runtime/workspace-contract.ts';
import type { ProjectFile } from '../ui/types.ts';

/** App presentation of generic file metadata. Core does not know this shape. */
export async function sourceEntry(files: PinoryHostApi['files'], path: string): Promise<ProjectFile> {
  const entry = await files.request({ action: 'stat', path }) as WorkspaceFileStat;
  return sourceFileEntry(entry);
}
export function sourceFileEntry(entry: WorkspaceFileStat): ProjectFile {
  return { name: entry.name, path: entry.path, type: entry.directory ? 'folder' : 'file', depth: 0,
    size: entry.size, modifiedAt: entry.modifiedAt, extension: entry.directory ? '' : extname(entry.name).toLowerCase(),
    hidden: entry.name.startsWith('.'), canWrite: entry.canWrite, canDelete: entry.canDelete, hasChildren: entry.directory };
}

/** The upload contract atomically creates; commit intentionally supports editing. */
export async function createEmptyFile(files: PinoryHostApi['files'], path: string) {
  await files.upload({ path, body: (async function* () {})(), contentLength: 0 });
}
