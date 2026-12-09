import { text } from "./language.ts";
import { createAppClient } from "../../../extension-runtime/app-client.ts";
export type FilesClient = ReturnType<typeof createAppClient>;
let client: FilesClient | undefined;
export function installFilesClient(value: FilesClient) { client = value; }
export function filesClient() { if (!client) throw new Error("Files App not initialized"); return client; }
export function fileUrl(operation: string, query: Record<string, string> = {}) {
  if (!client) throw new Error(text("filesClientPending"));
  return client.httpUrl("files", { ...query, operation });
}
