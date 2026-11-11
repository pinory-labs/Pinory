/** Host adapter boundary for future network drives. This is not an extension
 * permission grant or a declaration that arbitrary-language fs mounts exist. */
export type FileSource = {
  sourceId: string;
  providerId: string;
  remoteRoot: string;
  credentialRef?: string;
  access: "read" | "edit";
};
export type FileSourceCapabilities = {
  nativeMount: boolean;
  atomicCommit: boolean;
  versionChecks: boolean;
  locks: boolean;
  rename: boolean;
};
export type FileSourceRequest = { signal: AbortSignal; deadline: number };
export type FileSourceEntry = { path: string; name: string; kind: "file" | "folder"; size?: number; version?: string };
/** Each provider owns bounded concurrency, deadlines and interruption. Listing
 * source metadata must never connect to or stat every registered remote root. */
export interface FileSourceProvider {
  readonly id: string;
  readonly capabilities: FileSourceCapabilities;
  connect(source: FileSource, request: FileSourceRequest): Promise<void>;
  disconnect(source: FileSource, request: FileSourceRequest): Promise<void>;
  inspect(source: FileSource, path: string, request: FileSourceRequest): Promise<FileSourceEntry>;
  list(source: FileSource, path: string, page: { cursor?: string; limit: number }, request: FileSourceRequest): Promise<{ entries: FileSourceEntry[]; nextCursor?: string }>;
  read(source: FileSource, path: string, request: FileSourceRequest): AsyncIterable<Uint8Array>;
  commit(source: FileSource, path: string, content: AsyncIterable<Uint8Array>, expectedVersion: string | undefined, request: FileSourceRequest): Promise<FileSourceEntry>;
  mkdir(source: FileSource, path: string, request: FileSourceRequest): Promise<void>;
  move(source: FileSource, from: string, to: string, request: FileSourceRequest): Promise<void>;
  remove(source: FileSource, path: string, request: FileSourceRequest): Promise<void>;
}
