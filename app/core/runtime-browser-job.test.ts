import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import yazl from "yazl";

test("an isolated project sees browser installation progress and only reports ready while the target is installed", async t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-browser-job-"));
  const runtime = join(root, "runtime"), projectDir = join(root, "project");
  mkdirSync(projectDir);
  const env = { ...process.env };
  process.env.PINORY_HOME = join(root, "home");
  process.env.PINORY_RUNTIME_DIR = runtime;
  for (const key of Object.keys(process.env)) if (/^https?_proxy$/i.test(key)) delete process.env[key];
  const { manageRuntime } = await import("./runtime-installation-service.ts");
  const { writeProjectRuntimeSettings } = await import("./project-settings.ts");
  t.after(async () => {
    await (await import("./security/audit.ts")).flushSecurityAuditLogs();
    (await import("./control-plane/index.ts")).closeControlPlane();
    process.env = env;
    rmSync(root, { recursive: true, force: true });
  });
  writeProjectRuntimeSettings(projectDir, { executionMode: "project-isolated", approvalMode: "trusted" });
  const component = "browsers/chromium", version = "150.0.1.19";
  const status = () => manageRuntime({ projectDir }, { action: "status", component, version }) as Promise<any>;
  const missing = await status();
  assert.equal(missing.status, "missing");
  assert.equal(missing.target.platform, "linux");
  const assetPlatform = missing.target.arch === "arm64" ? "linux-arm64" : "linux64";
  const zip = new yazl.ZipFile();
  zip.addBuffer(Buffer.from("fixture"), `chrome-${assetPlatform}/chrome`, { mode: 0o100755 });
  zip.end();
  const bytes = await buffer(zip.outputStream);
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    assert.equal(String(url), `https://storage.googleapis.com/chrome-for-testing-public/${version}/${assetPlatform}/chrome-${assetPlatform}.zip`);
    return new Response(new Uint8Array(bytes), { headers: { "x-goog-hash": `md5=${createHash("md5").update(bytes).digest("base64")}`,
      "content-length": String(bytes.length) } });
  });
  const job = await manageRuntime({ projectDir }, { action: "install", component, version }) as any;
  assert.ok(job.id);
  const deadline = Date.now() + 20000;
  let current;
  do {
    current = await manageRuntime({ projectDir }, { action: "status", jobId: job.id }) as any;
    if (current.status === "failed" || current.status === "ready") break;
    await new Promise(done => setTimeout(done, 25));
  } while (Date.now() < deadline);
  assert.equal(current.status, "ready", current.error);
  assert.deepEqual(current.progress, { received: bytes.length, total: bytes.length });
  assert.equal((await status()).version, version);
  rmSync(join(runtime, component, version), { recursive: true });
  assert.equal((await status()).status, "missing");
});
