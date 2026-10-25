import { parentPort, workerData } from "node:worker_threads";
import { ExtensionBackgroundStore } from "./extension-background-store.ts";
const store = new ExtensionBackgroundStore(workerData.file);
parentPort!.on("message", ({ id, method, args }: { id: number; method: string; args: unknown[] }) => {
  try {
    if (!["attention", "retryAttention", "upsert", "index", "get", "enqueue", "queued", "claim", "finish", "remove", "plans", "bind", "unbind", "account", "status", "close", "reserveReceipt", "receipt", "activeReceipts", "updateReceipt", "suspend", "waiting", "resumeWaiting"].includes(method)) throw new Error("Unknown background storage method");
    const value = (store[method as keyof ExtensionBackgroundStore] as (...args: unknown[]) => unknown).apply(store, args);
    parentPort!.postMessage({ id, value });
    if (method === "close") parentPort!.close();
  } catch (error) { parentPort!.postMessage({ id, error: error instanceof Error ? error.message : String(error) }); }
});
