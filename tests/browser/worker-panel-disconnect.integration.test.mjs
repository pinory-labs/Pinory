import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import { BrowserWorkerRequests } from "../../app/builtin-apps/browser/worker-requests.ts";

test("the real Worker preserves the disconnected panel's cleared display through its transport", { timeout: 20000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-worker-panel-disconnect-"));
  const preload = join(root, "preload.mjs");
  const toolsUrl = new URL("../../resources/apps/pinory-browser/lib/tools.mjs", import.meta.url).href;
  // Seed a stale attached endpoint, using a real closed TCP port. This fixture
  // owns no browser and cannot stop unrelated processes during Worker shutdown.
  writeFileSync(preload, `import { createServer } from 'node:net';
    import { manager } from ${JSON.stringify(toolsUrl)};
    const listener = createServer();
    await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
    const port = listener.address().port;
    await new Promise(resolve => listener.close(resolve));
    const runtime = { session: 'disconnected', mode: 'attached', pid: process.pid,
      cdpUrl: 'http://127.0.0.1:' + port, ownedTargets: new Set(['old-page']) };
    runtime.browser = { owner: runtime, members: new Set([runtime]) };
    manager.sessions.set(runtime.session, runtime);
  `);
  const worker = spawn(process.execPath, ["--import", pathToFileURL(preload).href,
    fileURLToPath(new URL("../../resources/apps/pinory-browser/mcp/worker.mjs", import.meta.url))], {
    env: { ...process.env, PINORY_PROJECT_DIR: join(root, "project"), PINORY_AGENT_DIR: join(root, "agent"),
      PINORY_RUNTIME_DIR: join(root, "runtime") }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true
  });
  const requests = new BrowserWorkerRequests(value => worker.stdin.write(JSON.stringify(value) + "\n"));
  const lines = createInterface({ input: worker.stdout });
  let stderr = "";
  worker.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-2000); });
  lines.on("line", line => { requests.receive(JSON.parse(line)); });
  const exited = new Promise(resolve => worker.once("close", code => { requests.disconnect(); resolve(code); }));
  worker.once("error", () => requests.disconnect());
  const request = (method, params = {}) => requests.request(method, params, { timeout: 10000 });
  try {
    await request("pinory/ready");
    for (const action of ["bootstrap", "refresh", "refresh"]) {
      const panel = await request("pinory/panel", { sessionId: "viewer", action });
      assert.equal(panel.runtime.pageStatus, "disconnected");
      assert.equal(panel.view, null);
      assert.deepEqual(panel.tabs, []);
      assert.equal(panel.display, null, "Worker must not replace explicit null with stale display metadata");
      assert.match(panel.message, /连接已断开/);
    }
  } finally {
    const killTimer = setTimeout(() => worker.kill(), 3000);
    try {
      if (worker.exitCode === null) { await request("pinory/shutdown").catch(() => {}); worker.stdin.end(); }
      assert.equal(await exited, 0, stderr);
    } finally {
      clearTimeout(killTimer); lines.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
});
