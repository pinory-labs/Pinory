import { LocalExtensionWorker } from "./extension-local-worker.ts";
import { WorkerRpc } from "./security/worker-rpc.ts";

const workers = new Map<string, LocalExtensionWorker>();
let disposing = false;
const dispose = async () => {
  if (disposing) return;
  disposing = true;
  await Promise.allSettled([...workers.values()].map(worker => worker.close())); workers.clear();
};
const rpc = new WorkerRpc(process.stdin, process.stdout, async (method, { value, signal }) => {
  if (method === "project.dispose") { await dispose(); return; }
  if (disposing) throw new Error("Project Worker is stopping");
  if (method === "project.worker.create") {
    if (typeof value?.id !== "string" || workers.has(value.id)) throw new Error("Invalid Worker identity");
    const worker = await LocalExtensionWorker.start((method, request) =>
      rpc.call("project.host", { id: value.id, method, value: request.value }, { signal: request.signal, timeoutMs: null }));
    workers.set(value.id, worker);
    worker.onchild = event => { void rpc.call("project.child", { id: value.id, event }).catch(() => {}); };
    worker.onclose = error => {
      void rpc.call("project.worker.exited", { id: value.id, error: {
        ...error, name: error.name, message: error.message
      } }).catch(() => {});
    };
    return { threadId: worker.threadId };
  }
  const worker = workers.get(value?.id);
  // A lost close acknowledgement may be retried without replaying business work.
  if (method === "project.worker.close") { await worker?.close(); workers.delete(value.id); return; }
  if (!worker) throw new Error("Worker identity is no longer active");
  if (method === "project.worker.call") {
    const release = worker.retain();
    try { return await worker.rpc.call(value.method, value.value, { signal, timeoutMs: null }); }
    finally { release(); }
  }
  throw new Error("Unknown project Worker operation");
}, 16 * 1024 * 1024);
rpc.onclose = () => { void dispose().finally(() => { process.stdin.destroy(); process.stdout.end(); }); };
