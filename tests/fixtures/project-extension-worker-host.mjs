import { LocalExtensionWorker } from "../../app/core/extension-local-worker.ts";
import { WorkerRpc } from "../../app/core/security/worker-rpc.ts";

let worker;
const workers = new Map();
const rpc = new WorkerRpc(process.stdin, process.stdout, async (method, { value, signal }) => {
  if (method === "project.worker.create") {
    if (workers.has(value.id)) throw new Error("Worker identity already in use");
    const next = await LocalExtensionWorker.start((hostMethod, request) =>
      rpc.call("project.host", { id: value.id, method: hostMethod, value: request.value }, { signal: request.signal }));
    workers.set(value.id, next);
    next.onclose = error => {
      workers.delete(value.id);
      void rpc.call("project.worker.exited", { id: value.id, error: error.message }).catch(() => {});
    };
    return { pid: process.pid, threadId: next.threadId, cwd: process.cwd() };
  }
  if (method === "project.worker.call") {
    const target = workers.get(value.id);
    if (!target) throw new Error("Unknown Worker identity");
    return target.rpc.call(value.method, value.value, { signal });
  }
  if (method === "project.worker.close") {
    const target = workers.get(value.id); workers.delete(value.id);
    await target?.close();
    return;
  }
  if (method === "project.crash") process.exit(86);
  if (method === "project.ready") {
    worker ??= await LocalExtensionWorker.start((hostMethod, request) =>
      rpc.call("extension.host", { method: hostMethod, value: request.value }, { signal: request.signal }));
    return { pid: process.pid, cwd: process.cwd() };
  }
  if (method === "project.metrics") return { pid: process.pid, cwd: process.cwd(), memory: process.memoryUsage(), cpu: process.cpuUsage() };
  if (method === "project.dispose") {
    await worker?.close();
    await Promise.all([...workers.values()].map(item => item.close())); workers.clear();
    worker = undefined;
    return;
  }
  if (!worker) throw new Error("Project worker is not ready");
  return worker.rpc.call(method, value, { signal });
});

rpc.onclose = () => { void worker?.close(); for (const item of workers.values()) void item.close(); };
