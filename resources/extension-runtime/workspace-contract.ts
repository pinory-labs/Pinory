/** File scope for an App or plugin. */
export type CollaborationPurpose = "read" | "edit";
export type WorkspaceSource = { kind: "agent" | "app" | "plugin"; id: string };
export type SharedParticipant = { projectId: string; projectPath: string; access: CollaborationPurpose; state: 'pending' | 'accepted' | 'declined'; recipientId?: string; recipientName?: string };
export type SharedWorkspaceResource = {
  id: string; name: string; path: string; type: "file" | "folder";
  /** Host repository metadata; does not grant access to the owner's project. */
  ownerProjectId?: string;
  participants: SharedParticipant[]; revision: number; updatedAt: number;
  /** Host-verified mount/root identity. File contents may change through atomic saves. */
  rootIdentity: string;
  /** Temporary original delivery owned by a cooperation record. */
  collaborationTaskId?: string;
};
export type WorkspaceFileRequest = {
  action: "locations" | "inspect" | "stat" | "list" | "search" | "read" | "readBinary" | "commit" | "mkdir" | "move" | "delete";
  path?: string; paths?: string[]; destination?: string; name?: string;
  text?: string; contentBase64?: string; expectedVersion?: string;
  /** Opaque, caller-bound native directory cursor; do not parse or persist it. */
  cursor?: string; limit?: number; showHidden?: boolean; query?: string;
};
/** Metadata for one authorized ordinary entry; no parent enumeration or content read. */
export type WorkspaceFileStat = { path: string; name: string; directory: boolean; size: number; modifiedAt: string; canWrite: boolean; canDelete: boolean };
/** Current operation hints, not grants. Actual writes always authorize again. */
/** Optional operation hints for a source. Missing hints retain the standard
 * project-file operations; hints are not grants and never bypass authorization. */
export type FileOperationSupport = { createFile?: boolean; upload?: boolean; search?: boolean; recursiveDelete?: boolean };
export type WorkspaceFileListing = { path: string; canWrite: boolean; canDelete: boolean; entries: WorkspaceFileStat[]; nextCursor?: string; operations?: FileOperationSupport };
export type WorkspaceFileSearch = { entries: WorkspaceFileStat[]; scanned: number; truncated: boolean };
/** Convert one or more stable references and process paths using the active execution plan. */
export type ExtensionFilePathRequest = { direction: "native" | "reference"; paths: string[] };
export type ExtensionFilePathResult = { paths: string[] };
export const sourceKey = (source: WorkspaceSource) => `${source.kind}:${source.id}`;

/** Binary transfer is separate from the bounded JSON file-operation channel. */
export type FileUploadRequest = { path: string; body: AsyncIterable<Uint8Array>; contentLength?: number; signal?: AbortSignal };
export type FileUploadResult = { path: string; bytes: number };
