import { createAppBridge } from "../../../app-runtime/bridge.ts";
export type FilesBridge = ReturnType<typeof createAppBridge>;
let bridge: FilesBridge | undefined;
export function installFilesBridge(value: FilesBridge) { bridge = value; }
export function fileUrl(operation: string, query: Record<string, string> = {}) {
  if (!bridge) throw new Error("文件应用连接尚未初始化");
  return bridge.httpUrl("files", { ...query, operation });
}
