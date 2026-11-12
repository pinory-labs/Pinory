import { createInterface } from "node:readline";
import { manager, jobs } from "../lib/tools.mjs";
import { handleTool, shutdownBrowser } from "./handlers.mjs";
import { handleBrowserPanelRequest, setBrowserPanelManager } from "../lib/browser-panel.mjs";
import { openDisplayStream, displayInput, closeDisplayStream, displayMetadata, setDisplayActivityListener } from "../lib/display-runtime.mjs";
import { setSecretHostTransport } from "../lib/secret-broker-client.mjs";
import { usesSecretBrokerHostTransport } from "../lib/secret-broker-transport.mjs";
import { getToolErrorReport, formatToolError } from "../lib/error-report.mjs";
import { setProfileNamespaceInspector } from "../lib/profile-ownership.mjs";
import { browserServerInfo } from "../lib/app-info.mjs";

const serverInfo = browserServerInfo;
const activeRequests = new Map();
let shuttingDown = false;
let shutdownPromise;
const secretRequests = new Map();
setBrowserPanelManager(manager);
manager.onIdle = ({ expired = false } = {}) => send({ jsonrpc: "2.0", method: "pinory/idle", params: { sessions: 0, expired } });
setDisplayActivityListener(session => manager.noteHumanActivity(session));
jobs.onIdle = () => { if (!manager.sessions.size) manager.onIdle(); };
const namespaceRequests = new Map();
if (process.env.PINORY_BROWSER_CORE_SERVICE === "1") setProfileNamespaceInspector((namespace, observedAt) => new Promise(resolve => {
  const id = `namespace-${crypto.randomUUID()}`;
  const timer = setTimeout(() => { namespaceRequests.delete(id); resolve("unknown"); }, 7000);
  namespaceRequests.set(id, state => { clearTimeout(timer); namespaceRequests.delete(id); resolve(state); });
  send({ jsonrpc: "2.0", method: "pinory/namespace.inspect", params: { id, namespace, observedAt } });
}));
// Only the Core-owned browser Worker has a host callback on this stdio stream.
// Runner ownership alone must not switch generic MCP workers away from loopback HTTP.
if (usesSecretBrokerHostTransport()) setSecretHostTransport((broker, path, body, signal) => new Promise((resolve, reject) => {
  const id = `secret-${crypto.randomUUID()}`;
  const timer = setTimeout(() => finish(new Error("Secret Broker tunnel timed out")), 10000);
  const onAbort = () => finish(new Error("Secret Broker request cancelled"));
  signal?.addEventListener("abort", onAbort, { once: true });
  function finish(error, value) { clearTimeout(timer); signal?.removeEventListener("abort", onAbort); secretRequests.delete(id); error ? reject(error) : resolve(new Response(JSON.stringify(value.body), { status: value.status })); }
  secretRequests.set(id, value => finish(null, value));
  send({ jsonrpc: "2.0", method: "pinory/secret.request", params: { id, token: broker.token, path, body } });
}));

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on("line", (line) => void processLine(line));
input.on("close", () => void shutdown(0));
process.once("SIGINT", () => void shutdown(0));
process.once("SIGTERM", () => void shutdown(0));

async function processLine(line) {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }

  if (message.method === "notifications/cancelled") {
    const requestId = message.params?.requestId;
    const source = ["timeout", "revocation", "shutdown"].includes(message.params?.cancellationSource) ? message.params.cancellationSource : "upstream";
    activeRequests.get(String(requestId))?.abort(Object.assign(new Error("MCP request cancelled"), { cancellationSource: source }));
    return;
  }
  if (message.method === "pinory/display.input") { displayInput(message.params.id, message.params.data); return; }
  if (message.method === "pinory/secret.result") { secretRequests.get(message.params.id)?.(message.params); return; }
  if (message.method === "pinory/namespace.result") { namespaceRequests.get(message.params.id)?.(message.params.state); return; }
  if (message.method === "pinory/display.close") { closeDisplayStream(message.params.id); return; }
  if (message.id === undefined) return;

  const controller = new AbortController();
  activeRequests.set(String(message.id), controller);
  try {
    const context = requestContext(message.params, controller.signal);
    const result = await handleRequest(message.method, message.params ?? {}, context);
    send({ jsonrpc: "2.0", id: message.id, result });
  } catch (error) {
    const report = getToolErrorReport(error, { tool: message.params?.name, args: message.params?.arguments });
    send({
      jsonrpc: "2.0",
      id: message.id,
      error: {
        code: error?.name === "AbortError" || error?.code === "WORKFLOW_CANCELLED" ? -32800 : -32000,
        message: formatToolError(report),
        data: report
      }
    });
  } finally {
    activeRequests.delete(String(message.id));
  }
}

async function handleRequest(method, params, context) {
  if (method === "pinory/shutdown") return closeBrowsers();
  if (shuttingDown) throw new Error("Browser Worker is shutting down");
  if (method === "pinory/ready") return { serverInfo };
  if (method === "pinory/idle") return { sessions: manager.sessions.size, jobs: jobs.active.size };
  if (method === "pinory/identity") {
    const runtime = params.session ? manager.sessions.get(params.session) : manager.sessions.values().next().value;
    let origin; try { const url = new URL(runtime?.target?.url); if (["http:", "https:"].includes(url.protocol)) origin = url.origin; } catch {}
    return runtime ? { session: runtime.session, accountId: runtime.accountId, accountScope: runtime.accountScope, origin } : {};
  }
  if (method === "pinory/panel") {
    const result = await handleBrowserPanelRequest({ projectDir: process.env.PINORY_PROJECT_DIR, ...params });
    return { ...result, display: result.display === null ? null : displayMetadata(result.session) };
  }
  if (method === "pinory/display.open") { await openDisplayStream(params, data => send({jsonrpc:"2.0",method:"pinory/display.data",params:data})); return {}; }
  if (method === "pinory/tool.call") return handleTool(params, {
    ...context,
    authorizedWorkflowSource: params.workflowSource
  });
  throw new Error(`unsupported MCP method: ${method}`);
}

function requestContext(params, signal) {
  const progressToken = params?._meta?.progressToken;
  return {
    signal,
    env: params?._meta?.pinorySecretEnv ? { ...process.env, ...params._meta.pinorySecretEnv } : process.env,
    taskId: typeof params?._meta?.pinorySecretTaskId === "string" ? params._meta.pinorySecretTaskId : undefined,
    reportProgress(update = {}) {
      if (progressToken === undefined || progressToken === null) return;
      send({
        jsonrpc: "2.0",
        method: "notifications/progress",
        params: {
          progressToken,
          progress: (Number.isFinite(update.progress) ? update.progress : 0),
          total: (Number.isFinite(update.total) ? update.total : 1),
          ...(typeof update.message === "string" ? { message: update.message } : {})
        }
      });
    }
  };
}

async function shutdown(exitCode) {
  await closeBrowsers();
  process.exit(exitCode);
}

function closeBrowsers() {
  if (!shutdownPromise) {
    shuttingDown = true;
    for (const controller of activeRequests.values()) controller.abort(new Error("MCP worker is shutting down"));
    shutdownPromise = shutdownBrowser();
  }
  return shutdownPromise;
}

function send(message) {
  if (!process.stdout.destroyed) process.stdout.write(`${JSON.stringify(message)}\n`);
}
