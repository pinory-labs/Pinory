export const appBinaryFileEndpoint = "/api/apps/file-content";
export const appBinaryFileHeader = "x-pinory-file-transfer";
export const appBinaryDiagnosticHeader = "x-pinory-file-transfer-id";
export type AppBinaryFile = {
  version: string;
  /** Size of the whole file; body may be just the requested range. */
  size: number;
  body: ReadableStream<Uint8Array>;
};
export type AppBinaryRead = { range?: { start: number; end: number }; version?: string };
export type AppBinaryStat = {
  path: string;
  name: string;
  size: number;
  version: string;
  readable: true;
  limits: { saveMaxBytes?: number };
};
export type AppBinarySave = { path: string; content: Blob; version?: string };
export type AppBinarySaveResult = { status: "saved"; path: string; version: string };
export type AppFileDestination =
  | { status: "cancelled" }
  | { status: "download" }
  | { status: "selected"; path: string; version?: string };
export type AppFileSaveAs = { name: string; content: Blob };
export type AppFileSaveAsResult = AppBinarySaveResult | { status: "cancelled" } | { status: "download-started"; name: string };
export type AppFileReferenceSelection =
  | { cancelled: true }
  | { cancelled: false; file: { path: string; name: string } };
