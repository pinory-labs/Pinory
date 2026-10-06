import { createInterface } from "node:readline";
import { callTool, jobs, manager, tools } from "../lib/tools.mjs";
import { handleBrowserPanelRequest } from "../lib/browser-panel.mjs";
import { openDisplayStream, displayInput, closeDisplayStream, displayMetadata } from "../lib/display-runtime.mjs";
import { assertAgentControl } from "../lib/manual-control.mjs";
import { setSecretHostTransport } from "../lib/secret-broker-client.mjs";
import { formatToolError, getToolErrorReport } from "../lib/error-report.mjs";

const serverInfo = { name: "pi-browser-automation", version: "0.22.4" };
const protocolVersion = "2024-11-05";
const activeRequests = new Map();
let shuttingDown = false;
const secretRequests = new Map();
// A Runner-contained worker uses the same authenticated stdin/stdout channel for SecretRef.
// Container loopback never accidentally points at a separate host/credentials service.
if (process.env.PIAGENTUI_REQUIRE_RUNNER === "1") setSecretHostTransport((broker, path, body, signal) => new Promise((resolve, reject) => {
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
    activeRequests.get(String(requestId))?.abort(new Error(message.params?.reason || "MCP request cancelled"));
    return;
  }
  if (message.method === "pinory/display.input") { displayInput(message.params.id, message.params.data); return; }
  if (message.method === "pinory/secret.result") { secretRequests.get(message.params.id)?.(message.params); return; }
  if (message.method === "pinory/display.close") { closeDisplayStream(message.params.id); return; }
  if (message.id === undefined) return;

  const controller = new AbortController();
  activeRequests.set(String(message.id), controller);
  try {
    const context = requestContext(message.params, controller.signal);
    const result = await handleRequest(message.method, message.params ?? {}, context);
    send({ jsonrpc: "2.0", id: message.id, result });
  } catch (error) {
    send({
      jsonrpc: "2.0",
      id: message.id,
      error: {
        code: error?.name === "AbortError" ? -32800 : -32000,
        message: error instanceof Error ? error.message : String(error)
      }
    });
  } finally {
    activeRequests.delete(String(message.id));
  }
}

async function handleRequest(method, params, context) {
  if (method === "initialize") {
    return {
      protocolVersion,
      capabilities: { tools: {} },
      serverInfo
    };
  }
  if (method === "ping") return {};
  if (method === "pinory/idle") return { sessions: manager.sessions.size };
  if (method === "pinory/identity") {
    const runtime = params.session ? manager.sessions.get(params.session) : manager.sessions.values().next().value;
    let origin; try { const url = new URL(runtime?.target?.url); if (["http:", "https:"].includes(url.protocol)) origin = url.origin; } catch {}
    return runtime ? { session: runtime.session, accountId: runtime.accountId, accountScope: runtime.accountScope, origin } : {};
  }
  if (method === "pinory/panel") {
    const result = await handleBrowserPanelRequest({ projectDir: process.env.PIAGENTUI_PROJECT_DIR, ...params });
    return { ...result, display: displayMetadata(result.session) };
  }
  if (method === "pinory/display.open") { await openDisplayStream(params, data => send({jsonrpc:"2.0",method:"pinory/display.data",params:data})); return {}; }
  if (method === "tools/list") return { tools };
  if (method === "tools/call") {
    try {
      const session = params.arguments?.session;
      const epoch = session && manager.sessions.has(session) ? assertAgentControl(session) : undefined;
      const value = await callTool(params.name, params.arguments ?? {}, context);
      if (epoch !== undefined && manager.sessions.has(session)) {
        try { assertAgentControl(session, epoch); }
        catch (error) {
          if (value?.status !== "waiting_for_user") throw error;
          // Only the checkpoint identifier/status may return while a human can type credentials.
          return { content: [{ type: "text", text: JSON.stringify({ runId: value.runId, status: value.status, completedSteps: value.completedSteps, reason: "人工接管，请交还控制权后恢复原任务" }) }],
            structuredContent: { runId: value.runId, status: value.status, completedSteps: value.completedSteps, reason: "manual-control" }, isError: false };
        }
      }
      return {
        content: [{ type: "text", text: formatResult(value) }],
        structuredContent: structuredResult(value),
        isError: false
      };
    } catch (error) {
      if (error?.name === "AbortError" || context.signal.aborted) throw error;
      const report = getToolErrorReport(error, { tool: params.name, args: params.arguments ?? {} });
      return {
        content: [{ type: "text", text: formatToolError(report) }],
        structuredContent: report,
        isError: true
      };
    }
  }
  throw new Error(`unsupported MCP method: ${method}`);
}

function requestContext(params, signal) {
  const progressToken = params?._meta?.progressToken;
  return {
    signal,
    env: params?._meta?.pinorySecretEnv ? { ...process.env, ...params._meta.pinorySecretEnv } : process.env,
    taskId: typeof params?._meta?.piagentuiSecretTaskId === "string" ? params._meta.piagentuiSecretTaskId : undefined,
    reportProgress(update = {}) {
      if (progressToken === undefined || progressToken === null) return;
      send({
        jsonrpc: "2.0",
        method: "notifications/progress",
        params: {
          progressToken,
          progress: finiteNumber(update.progress, 0),
          total: finiteNumber(update.total, 1),
          ...(typeof update.message === "string" ? { message: update.message } : {})
        }
      });
    }
  };
}

async function shutdown(exitCode) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const controller of activeRequests.values()) controller.abort(new Error("MCP worker is shutting down"));
  await jobs.shutdown();
  await manager.shutdown({ preserveManaged: false });
  process.exit(exitCode);
}

function send(message) {
  if (!process.stdout.destroyed) process.stdout.write(`${JSON.stringify(message)}\n`);
}

function formatResult(value) {
  if (value && typeof value === "object" && typeof value.text === "string" && value.data) return value.text;
  return JSON.stringify(sanitizeJson(value), null, 2);
}

function sanitizeJson(value) {
  if (value === undefined) return null;
  return JSON.parse(JSON.stringify(value));
}

function structuredResult(value) {
  const json = sanitizeJson(value);
  if (json && typeof json === "object" && !Array.isArray(json)) return json;
  return Array.isArray(json) ? { items: json } : { value: json };
}

function finiteNumber(value, fallback) {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}
