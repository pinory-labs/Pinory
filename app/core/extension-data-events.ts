import { EventEmitter } from "node:events";
import type { ExtensionKind } from "../shared/extension-runtime.ts";
import { pathKey } from "./path-utils.ts";

type DataChange = { projectDir: string; extensionId: string; extensionKind: ExtensionKind };
const events = new EventEmitter();
const pending = new Map<string, DataChange>();
let timer: ReturnType<typeof setTimeout> | undefined;
export function notifyExtensionDataChanged(change: DataChange): void {
  pending.set(JSON.stringify([pathKey(change.projectDir), change.extensionKind, change.extensionId]), change);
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
