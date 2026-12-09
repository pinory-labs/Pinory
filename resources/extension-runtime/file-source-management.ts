import type { FileServerProtocol } from './file-server-address.ts';

export type FileSourceRecipient = { id: string; name: string; kind: 'project' | 'account' };
export type ManagedFileSource = {
  id: string; name: string; providerId: 'pinory-local' | FileServerProtocol; path: string; type: 'file' | 'folder';
  connection?: { url: string; hostKey?: string; credentialRef?: { source: 'provider'; provider: string; id: string } };
  owned: boolean; origin: { id: string; name: string }; access: 'read' | 'edit';
  state: 'pending' | 'accepted' | 'declined'; revision: number;
  recipients: Array<{ id: string; name: string; access: 'read' | 'edit'; state: 'pending' | 'accepted' | 'declined' }>;
};
export type FileSourceMutation = {
  action: 'save'; id?: string; revision?: number; name: string; path: string;
  recipients: Array<{ id: string; access: 'read' | 'edit' }>;
} | { action: 'remove' | 'accept' | 'decline'; id: string; revision: number }
  | { action: 'reinvite'; id: string; revision: number; recipientId: string };

export type FileSourcePage = { cursor?: string; limit?: number };
export type FileSourceManagementRequest = FileSourceMutation
  | { action: 'connect'; id?: string; revision?: number; name: string; url: string; access: 'read' | 'edit'; hostKey?: string; credentialRef?: { source: 'provider'; provider: string; id: string } }
  | { action: 'disconnect'; id: string; revision: number }
  | ({ action: 'list' } & FileSourcePage)
  | ({ action: 'recipients'; query?: string } & FileSourcePage)
  | ({ action: 'browse'; path: string } & FileSourcePage);
export type FileSourceBrowsePage = { path: string; parent: string | null; entries: Array<{ name: string; path: string; directory: boolean }>; nextCursor?: string };
export type FileSourceManagementResult =
  | { kind: 'sources'; sources: ManagedFileSource[]; nextCursor?: string; canConnect?: boolean }
  | { kind: 'recipients'; recipients: FileSourceRecipient[]; nextCursor?: string }
  | ({ kind: 'browse' } & FileSourceBrowsePage);
