import { parentPort } from "node:worker_threads";
import { ExtensionBackgroundStore } from "./extension-background-store.ts";

// One host storage thread, at most 32 open databases. Project facades keep
// scheduling identity in the host; evicting a connection never restarts a job.
const stores = new Map<string, { store: ExtensionBackgroundStore; used: number }>();
const methods = new Set(["attention", "retryAttention", "upsert", "index", "get", "enqueue", "queued", "claim", "finish", "remove", "plans", "bind", "unbind", "account", "status", "close", "reserveReceipt", "receipt", "activeReceipts", "updateReceipt", "suspend", "waiting", "resumeWaiting"]);
parentPort!.on("message", ({ id, file, method, args, recoverHost }: { id: number; file: string; method: string; args: unknown[]; recoverHost: boolean }) => {
  let initialized = false;
  try {
    if (method === "$retire") {
      for (const { store } of stores.values()) store.close(true);
      stores.clear();
      // Keep the port alive through the acknowledgement. The host detaches
      // this worker and then terminates it before accepting more commands.
      parentPort!.postMessage({ id });
      return;
    }
    if (!methods.has(method)) throw new Error("Unknown background storage method");
    const now = Date.now();
    for (const [key, value] of stores) if (key !== file && (stores.size >= 32 || now - value.used > 30_000)) {
      value.store.close(true); stores.delete(key);
    }
    let entry = stores.get(file);
    if (!entry) entry = { store: new ExtensionBackgroundStore(file, recoverHost), used: now };
    initialized = true; stores.delete(file); stores.set(file, entry); entry.used = now;
    const value = (entry.store[method as keyof ExtensionBackgroundStore] as (...args: unknown[]) => unknown).apply(entry.store, args);
    if (method === "close") stores.delete(file);
    parentPort!.postMessage({ id, value, initialized });
  } catch (error) { parentPort!.postMessage({ id, initialized, error: error instanceof Error ? error.message : String(error) }); }
});
