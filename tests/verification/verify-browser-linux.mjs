// Run inside a disposable Linux Runner container with resources/ mounted read-only.
// Exercises the real Pinory Browser Display launcher and RFB byte tunnel; no business websites.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { verificationTemp as tmpdir } from "./context.mjs";
import { join } from "node:path";
import assert from "node:assert/strict";
const root = mkdtempSync(join(tmpdir(), "pinory-linux-screen-")); mkdirSync(join(root, "agent"));
const site = createServer((_req, res) => { res.setHeader("Content-Type", "text/html"); res.end('<html><title>Pinory Linux acceptance</title><body style="background:#cfe5ff;padding:40px"><h1>Linux Screen</h1><input id="typing" autofocus><p id="value"></p><script>typing.oninput=()=>value.textContent=typing.value</script></body></html>'); });
site.listen(0, "127.0.0.1"); await new Promise(r => site.once("listening", r));
const worker = spawn(process.execPath, ["/app/resources/extensions/pinory-browser/mcp/server.mjs"], { env: { ...process.env, HOME: "/tmp", PINORY_PROJECT_DIR: root, PINORY_AGENT_DIR: join(root, "userdata", ".pi"), PINORY_RUNTIME_DIR: join(root, "runtime"), PINORY_REQUIRE_RUNNER: "1", PINORY_RUNNER_MANAGED: "1", PINORY_BROWSER_CORE_SERVICE: "1" }, stdio: ["pipe", "pipe", "pipe"] });
let seq = 0, pending = new Map(), lineBuffer = "", rfb = Buffer.alloc(0), bytes = 0, errors = "";
worker.stderr.on("data", b => { errors = (errors + b.toString()).slice(-4000); });
worker.stdout.on("data", b => {
  lineBuffer += b.toString(); let newline;
  while ((newline = lineBuffer.indexOf("\n")) >= 0) {
    const line = lineBuffer.slice(0, newline); lineBuffer = lineBuffer.slice(newline + 1); const m = JSON.parse(line);
    if (m.method === "pinory/display.data" && m.params.data) { const data = Buffer.from(m.params.data, "base64"); rfb = Buffer.concat([rfb, data]); bytes += data.length; }
    else if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); clearTimeout(p.timer); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); }
  }
});
function send(value) { worker.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...value }) + "\n"); }
function request(method, params = {}) { return new Promise((resolve, reject) => { const id = ++seq, timer = setTimeout(() => reject(new Error(`timeout ${method}: ${errors}`)), 45000); pending.set(id, { resolve, reject, timer }); send({ id, method, params }); }); }
async function call(name, args) { const r = await request("tools/call", { name, arguments: args }); if (r.isError) throw new Error(JSON.stringify(r.structuredContent)); return r.structuredContent; }
const pause = ms => new Promise(r => setTimeout(r, ms));
async function take(count) { const end = Date.now() + 10000; while (rfb.length < count) { if (Date.now() > end) throw new Error(`RFB stalled waiting ${count}, have ${rfb.length}`); await pause(20); } const b = rfb.subarray(0, count); rfb = rfb.subarray(count); return b; }
function input(data) { send({ method: "pinory/display.input", params: { id: "screen", data: data.toString("base64") } }); }
function key(symbol) { const b = Buffer.alloc(16); b[0] = b[8] = 4; b[1] = 1; b.writeUInt32BE(symbol, 4); b.writeUInt32BE(symbol, 12); input(b); }
try {
  await request("initialize"); await call("account_save", { accountId: "default", mode: process.env.PINORY_LINUX_TEST_MODE ?? "chrome", ...(process.env.PINORY_LINUX_TEST_BROWSER ? { browserPath: process.env.PINORY_LINUX_TEST_BROWSER } : {}), fingerprintSeed: 2048069166, viewport: { width: 800, height: 600 }, allowedDomains: ["127.0.0.1"], confirm: true });
  const launchStart = Date.now(); await call("browser_launch", { session: "screen", accountId: "default", headed: true, url: `http://127.0.0.1:${site.address().port}/`, confirm: true });
  const panel = await request("pinory/panel", { sessionId: "viewer-one", action: "bootstrap" }); assert.equal(panel.display.backend, "rfb");
  await request("pinory/display.open", { id: "screen", session: "screen", viewer: "viewer-one" });
  const hello = await take(12); assert.equal(hello.toString(), "RFB 003.008\n"); input(hello);
  const count = (await take(1))[0]; const security = await take(count); assert.ok(security.includes(1)); input(Buffer.from([1])); assert.equal((await take(4)).readUInt32BE(), 0); input(Buffer.from([1]));
  const init = await take(24), width = init.readUInt16BE(0), height = init.readUInt16BE(2); await take(init.readUInt32BE(20));
  const encoding = Buffer.alloc(8); encoding[0] = 2; encoding.writeUInt16BE(1, 2); input(encoding);
  const update = Buffer.alloc(10); update[0] = 3; update.writeUInt16BE(width, 6); update.writeUInt16BE(height, 8); input(update);
  const frame = await take(4); assert.equal(frame[0], 0); assert.ok(frame.readUInt16BE(2) > 0); const rectangle = await take(12); assert.equal(rectangle.readInt32BE(8), 0);
  const pixels = await take(rectangle.readUInt16BE(4) * rectangle.readUInt16BE(6) * init[4] / 8); assert.ok(pixels.some(b => b > 0));
  console.log(JSON.stringify({ firstFrame: true, width, height, firstFrameMs: Date.now() - launchStart, bytes }));
  const processes = [];
  for (const id of readdirSync("/proc").filter(id => /^\d+$/.test(id))) {
    try { const name=readFileSync(`/proc/${id}/comm`,"utf8").trim(),status=readFileSync(`/proc/${id}/status`,"utf8");
      const rssKiB=Number(status.match(/^VmRSS:\s+(\d+)/m)?.[1]??0); let pssKiB=null;
      try { pssKiB=Number(readFileSync(`/proc/${id}/smaps_rollup`,"utf8").match(/^Pss:\s+(\d+)/m)?.[1]??0); } catch {}
      if(rssKiB)processes.push({name,rssKiB,pssKiB}); } catch {}
  }
  console.log(JSON.stringify({memorySample:processes,note:"RSS per process shares mapped libraries; includes the test driver. No model calls."}));
  key(97); await pause(200); assert.ok(JSON.stringify(await call("browser_state", { session: "screen" })).includes("Pinory Linux acceptance"));
  await call("workflow_save", { confirm: true, workflow: { version: 1, name: "focus-input", steps: [{ id: "focus", type: "click", selector: "#typing" }] } });
  await call("workflow_replay", { session: "screen", name: "focus-input", confirmSensitive: true });
  await pause(1600); await request("pinory/panel", { sessionId: "viewer-one", action: "take_control" });
  key(98); await pause(200);
  const blocked = await request("tools/call", { name: "browser_state", arguments: { session: "screen" } }); assert.equal(blocked.isError, true);
  await request("pinory/panel", { sessionId: "viewer-two", action: "bootstrap" }); await request("pinory/panel", { sessionId: "viewer-two", action: "take_control" });
  const old = await request("pinory/panel", { sessionId: "viewer-one", action: "refresh" }); assert.equal(old.lease.heldByCurrentPanel, false);
  key(99); await pause(100); await request("pinory/panel", { sessionId: "viewer-two", action: "release_control" });
  const state = await call("browser_state", { session: "screen" }); assert.ok(JSON.stringify(state).includes("Pinory Linux acceptance"));
  await call("workflow_save", { confirm: true, workflow: { version: 1, name: "rfb-input", steps: [{ id: "only-holder-typed", type: "assertValue", selector: "#typing", expected: "b" }] } });
  assert.equal((await call("workflow_replay", { session: "screen", name: "rfb-input", confirmSensitive: true })).status, "completed");
  send({ method: "pinory/display.close", params: { id: "screen" } });
  await call("browser_stop", { session: "screen", confirm: true }); assert.equal((await request("pinory/idle")).sessions, 0);
  console.log("PASS: real Linux Xvnc first frame, private RFB tunnel, lease takeover/eviction, Agent read gate, close/cleanup");
} finally { worker.stdin.end(); for (const p of pending.values()) clearTimeout(p.timer); site.close(); }
