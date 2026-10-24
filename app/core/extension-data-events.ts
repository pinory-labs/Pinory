import { EventEmitter } from "node:events";
import type { ExtensionKind } from "../shared/extension-runtime.ts";
import { pathKey } from "./path-utils.ts";

type DataChange = { projectDir: string; extensionId: string; extensionKind: ExtensionKind; sharedFiles?: boolean };
const events = new EventEmitter();
const pending = new Map<string, DataChange>();
let timer: ReturnType<typeof setTimeout> | undefined;
export function notifyExtensionDataChanged(change: DataChange): void {
  const key = JSON.stringify([pathKey(change.projectDir), change.extensionKind, change.extensionId]);
  pending.set(key, { ...change, sharedFiles: change.sharedFiles || pending.get(key)?.sharedFiles });
  if (!timer) {
    timer = setTimeout(() => {
      timer = undefined;
      const changes = [...pending.values()]; pending.clear();
      for (const item of changes) events.emit("changed", item);
    }, 75);
    timer.unref();
  }
}
export function onExtensionDataChanged(listener: (change: DataChange) => void): () => void {
  events.on("changed", listener);
  return () => { events.off("changed", listener); };
}
