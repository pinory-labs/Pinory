import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { Writable } from "node:stream";
import { WorkerRpc } from "../../core/security/worker-rpc.ts";

const send = process.stdout.write.bind(process.stdout);
const out = new Writable({ write(chunk, _encoding, done) { send(chunk, done); } });
process.stdout.write = process.stderr.write.bind(process.stderr) as typeof process.stdout.write;
Object.assign(process.env, {
  PINORY_PROJECT_DIR: "/workspace/scratch/browser", PINORY_AGENT_DIR: "/workspace/scratch/browser/.pi",
  PINORY_BROWSER_GLOBAL_ACCOUNTS: "0", PINORY_RUNNER_MANAGED: "1",
});
const pkg = "file:///workspace/package/extensions/browser/lib/";
let started = false;
const rpc = new WorkerRpc(process.stdin, out, async (method, { value, signal }) => {
  if (method !== "browser.replay" || started) throw new Error("Unsupported credential browser request");
  started = true;
  const origin = new URL(value.origin);
  const authority = `${origin.hostname}:${origin.port || 443}`;
  const proxy = createServer((_req, res) => { res.writeHead(403); res.end(); });
  proxy.maxConnections = 12;
  proxy.on("connect", (request, client, head) => {
    const id = randomUUID();
    const life = new AbortController();
    const active = AbortSignal.any([signal, life.signal]);
    const close = () => {
      if (life.signal.aborted) return;
      life.abort();
      client.destroy();
      void rpc.call("tls.close", id, { timeoutMs: 1000 }).catch(() => {});
    };
    client.on("error", close);
    client.once("close", close);
    if (request.url !== authority) { client.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n"); return; }
    client.pause();
    void (async () => {
      await rpc.call("tls.open", id, { signal: active, timeoutMs: 9000 });
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      const forward = async (bytes: Buffer) => {
        for (let offset = 0; offset < bytes.length; offset += 65536) {
          await rpc.call("tls.write", { id, data: bytes.subarray(offset, offset + 65536).toString("base64") },
            { signal: active, timeoutMs: 15_000 });
        }
      };
      const upload = async () => {
        await forward(head);
        for await (const bytes of client) await forward(bytes);
      };
      const download = async () => {
        while (!active.aborted) {
          const data = await rpc.call<string | null>("tls.read", id, { signal: active, timeoutMs: 30_000 });
          if (data === null) break;
          if (!client.write(Buffer.from(data, "base64"))) await once(client, "drain", { signal: active });
        }
      };
      await Promise.race([upload(), download()]);
    })().catch(() => {}).finally(close);
  });
  proxy.listen(0, "127.0.0.1");
  try {
    await once(proxy, "listening", { signal });
    const port = (proxy.address() as { port: number }).port;
    const [{ manager }, { replayWorkflow }] = await Promise.all([import(pkg + "tools.mjs"), import(pkg + "workflow.mjs")]);
    try {
      const session = "credential-workflow";
      await manager.launch({ session, mode: "chrome", headed: false, signal, isolatedProxy: `http://127.0.0.1:${port}` });
      let uses = 0;
      const run = await replayWorkflow(manager, { ...value.workflow, session, parameters: value.parameters,
        totalTimeoutMs: 30_000, confirmSensitive: true, signal,
        resolveSecret: async (secretRef: unknown, action: string, options: { origin: string; field?: string; signal: AbortSignal }) => {
          if (action !== "browser_type" || options.origin !== origin.origin) throw new Error("Credential destination changed");
          const secret = await rpc.call<string>("browser.field", { secretRef, field: options.field ?? "secret" },
            { signal: AbortSignal.any([signal, options.signal]), timeoutMs: 8000 });
          uses++;
          const lease = { value: secret, release: async () => { lease.value = ""; } };
          return lease;
        },
      }, value.workflowSource);
      return run.status === "completed" && uses > 0;
    } finally {
      await manager.shutdown({ preserveManaged: false });
    }
  } catch {
    // No page, workflow diagnostic, trace, or filename crosses the return boundary.
    return false;
  } finally { proxy.close(); }
});
