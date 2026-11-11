export type ProjectFile = {
  name: string;
  type: "file" | "folder" | "symlink";
  depth: number;
  path: string;
  size?: number;
  modifiedAt?: string;
  extension?: string;
  hidden?: boolean;
  canDelete: boolean;
  canWrite?: boolean;
  hasChildren?: boolean;
};

export type ProjectDirectoryPage = {
  path: string;
  canWrite?: boolean;
  operations?: import('../../../extension-runtime/workspace-contract.ts').FileOperationSupport;
  entries: ProjectFile[];
  nextCursor?: string;
};

export type ProjectSearchResult = {
  entries: ProjectFile[];
  truncated: boolean;
  scanned: number;
};

export type FilePreview = {
  canWrite?: boolean;
  revision?: string;
  kind: "text" | "image" | "video" | "audio" | "pdf" | "docx" | "binary";
  path: string;
  name: string;
  size: number;
  mime: string;
  language: string;
  content?: string;
  contentBase64?: string;
  width?: number;
  height?: number;
  imagePreviewBlocked?: boolean;
  truncated?: boolean;
  message?: string;
};
