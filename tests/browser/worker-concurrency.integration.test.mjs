import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { browserSessionNamespace, publicBrowserResult } from "../../app/builtin-apps/browser/session-routing.ts";

const root = mkdtempSync(join(tmpdir(), "pinory-browser-worker-concurrent-"));
process.env.PINORY_PROJECT_DIR = join(root, "project");
process.env.PINORY_AGENT_DIR = join(root, "agent");
process.env.PINORY_RUNTIME_DIR = join(root, "runtime");
const { discoverSystemChrome } = await import("../../resources/apps/pinory-browser/lib/browser-manager.mjs");
const { saveAccount, accountProfileDir } = await import("../../resources/apps/pinory-browser/lib/storage.mjs");
const { paths } = await import("../../resources/apps/pinory-browser/lib/paths.mjs");
const executable = process.env.PINORY_TEST_BROWSER_PATH ?? discoverSystemChrome();
test.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

test("the supervised Worker routes two callers independently and shuts the physical browser down cleanly", { skip: !executable, timeout: 90000 }, async () => {
  const account = saveAccount({ accountId: "worker-test", mode: "chrome", browserPath: executable, interactionMode: "direct" });
  const profileDir = accountProfileDir(account);
  if (process.platform === "linux") {
    mkdirSync(profileDir, { recursive: true });
    symlinkSync("aaaaaaaaaaaa-311", join(profileDir, "SingletonLock"));
    symlinkSync("/tmp/obsolete/socket", join(profileDir, "SingletonSocket"));
    symlinkSync("obsolete-cookie", join(profileDir, "SingletonCookie"));
    writeFileSync(join(profileDir, "user-note.txt"), "preserve-profile-data");
    const lock = join(paths.profileLocksDir, `${account.profileName}.lock`);
    mkdirSync(lock, { recursive: true });
    writeFileSync(join(lock, "owner.json"), JSON.stringify({ token: "obsolete-worker", ownerHostname: "aaaaaaaaaaaa", ownerPid: process.pid, browserPid: process.pid }));
  }
  const server = createServer((request, response) => { response.setHeader("content-type", "text/html"); response.end(`<title>${request.url}</title><button>Test</button>`); });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const worker = spawn(process.execPath, ["--experimental-strip-types", fileURLToPath(new URL("../../resources/apps/pinory-browser/mcp/worker.mjs", import.meta.url))],
    { env: { ...process.env, PINORY_BROWSER_CORE_SERVICE: "1" }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  const pending = new Map();
  let sequence = 0, namespaceChecks = 0, stderr = "";
  worker.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-2000); });
  const exited = new Promise(resolve => worker.once("close", code => {
    for (const { reject, timer } of pending.values()) { clearTimeout(timer); reject(new Error(`Worker exited ${code}: ${stderr}`)); }
    pending.clear(); resolve(code);
  }));
  const lines = createInterface({ input: worker.stdout });
  const send = value => worker.stdin.write(`${JSON.stringify(value)}\n`);
  lines.on("line", line => {
    const value = JSON.parse(line);
    if (value.method === "pinory/namespace.inspect") {
      namespaceChecks++;
      send({ jsonrpc: "2.0", method: "pinory/namespace.result", params: { id: value.params.id, state: value.params.namespace === "aaaaaaaaaaaa" ? "absent" : "unknown" } });
      return;
    }
    const call = pending.get(value.id); if (!call) return;
    clearTimeout(call.timer); pending.delete(value.id);
    value.error ? call.reject(new Error(value.error.message)) : call.resolve(value.result);
  });
  function request(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Worker request timed out: ${method}; ${stderr}`)); }, 30000);
      pending.set(id, { resolve, reject, timer }); send({ jsonrpc: "2.0", id, method, params });
    });
  }
  async function tool(owner, name, args) {
    const result = await request("pinory/tool.call", { name, arguments: owner.arguments(args) });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    return publicBrowserResult(result).structuredContent;
  }
  const a = browserSessionNamespace({ sessionId: "worker-agent-a" });
  const b = browserSessionNamespace({ sessionId: "worker-agent-b" });
  try {
    await request("pinory/ready");
    const args = { session: "default", accountId: "worker-test", headed: false, interactionMode: "direct", confirm: true };
    const [first, second] = await Promise.all([tool(a, "browser_launch", { ...args, url: `${base}/a` }), tool(b, "browser_launch", { ...args, url: `${base}/b` })]);
    assert.equal(first.pid, second.pid); assert.notEqual(first.target.id, second.target.id);
    assert.equal(first.session, "default"); assert.equal(second.session, "default");
    const [ea, eb] = await Promise.all([tool(a, "browser_environment", {}), tool(b, "browser_environment", {})]);
    assert.equal(ea.activeSessions.length, 1); assert.equal(eb.activeSessions.length, 1);
    await tool(a, "browser_stop", { session: "default", confirm: true });
    const open = await tool(b, "browser_open", { session: "default", url: `${base}/b-survives` });
    assert.equal(open.title, "/b-survives");
    const shutdown = await request("pinory/shutdown");
    assert.equal(shutdown.failures, 0);
    worker.stdin.end();
    assert.equal(await exited, 0);
    if (process.platform === "linux") {
      assert.ok(namespaceChecks >= 2);
      assert.equal(readFileSync(join(profileDir, "user-note.txt"), "utf8"), "preserve-profile-data");
    }
  } finally {
    if (worker.exitCode === null) { try { await request("pinory/shutdown"); } catch {} worker.stdin.end(); }
    await exited; lines.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  }
});
