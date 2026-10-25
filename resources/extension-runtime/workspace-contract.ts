export type FileAccessMode = "own" | "follow";
export type CollaborationPurpose = "read" | "edit";
export type WorkspaceSource = { kind: "agent" | "app" | "plugin"; id: string };
export type SharedParticipant = { projectId: string; projectPath: string; access: CollaborationPurpose };
export type SharedWorkspaceResource = {
  id: string; name: string; path: string; type: "file" | "folder";
  participants: SharedParticipant[]; revision: number; updatedAt: number;
  /** Host-verified mount/root identity. File contents may change through atomic saves. */
  rootIdentity: string;
  /** Temporary original delivery owned by a cooperation record. */
  collaborationTaskId?: string;
};
export type WorkspaceFileRequest = {
  action: "locations" | "inspect" | "list" | "read" | "commit" | "mkdir" | "move" | "delete";
  path?: string; paths?: string[]; destination?: string; name?: string;
  text?: string; contentBase64?: string; expectedVersion?: string;
};
export const sourceKey = (source: WorkspaceSource) => `${source.kind}:${source.id}`;
