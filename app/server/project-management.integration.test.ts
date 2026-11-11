import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { provisionProjects } from "../../tests/fixtures/control-plane.ts";
import { ownerClient } from "../../tests/fixtures/owner-client.ts";

test("host access gates project creation, rename and deletion; isolated projects remain readable", { timeout: 45_000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-project-management-"));
  const home = join(root, "home"), targetPath = join(root, "target");
  mkdirSync(home, { recursive: true });
  mkdirSync(targetPath);
  provisionProjects(home, [{
    id: "default", name: "Default", path: join(home, "default"), summary: "Default", executionMode: "host-unrestricted"
  }]);
  const reservation = createServer();
  reservation.listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const port = (reservation.address() as { port: number }).port;
  await new Promise<void>(resolve => reservation.close(() => resolve()));
  const child = spawn(process.execPath, ["--experimental-strip-types", fileURLToPath(new URL("./server.ts", import.meta.url))], {
    env: { ...process.env, PINORY_HOME: home, PINORY_RUNTIME_HOME: join(root, "runtime"), PINORY_CACHE_DIR: join(root, "cache"),
      PINORY_HOST: "127.0.0.1", PINORY_PORT: String(port), PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1" },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let output = "";
  child.stdout!.on("data", chunk => { output += String(chunk); });
  child.stderr!.on("data", chunk => { output += String(chunk); });
  t.after(async () => {
    if (child.exitCode === null) { child.kill(); await once(child, "exit"); }
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  const origin = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 20_000;
  for (;;) {
    try { if ((await globalThis.fetch(origin + "/api/auth/status")).ok) break; }
    catch { /* Wait for the isolated server to listen. */ }
    assert.ok(Date.now() < deadline && child.exitCode === null, `Server startup failed: ${output}`);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  const fetch = await ownerClient(origin);
  const request = async (path: string, method: string, body?: unknown) => {
    const response = await fetch(origin + path, { method, ...(body === undefined ? {} : {
      headers: { "content-type": "application/json" }, body: JSON.stringify(body)
    }) });
    return { response, value: await response.json() as Record<string, unknown> };
  };

  const bootstrap = await (await fetch(origin + "/api/bootstrap")).json() as { projectId: string; projects: Array<{ id: string }> };
  assert.equal(bootstrap.projectId, bootstrap.projects[0]!.id);
  const health = await (await fetch(origin + "/api/health")).json() as Record<string, unknown>;
  assert.equal("defaultProjectPath" in health, false);
  assert.equal((await fetch(`${origin}/api/bootstrap?projectId=unknown-project`)).status, 404);
  const permissionProjectId = bootstrap.projects[0]!.id;
  const created = await request("/api/projects", "POST", { path: targetPath, name: "Target", permissionProjectId });
  assert.equal(created.response.status, 200, JSON.stringify(created.value));
  const targetId = (created.value.project as { id: string }).id;
  const targetBootstrap = await (await fetch(`${origin}/api/bootstrap?projectId=${encodeURIComponent(targetId)}`)).json() as { projectId: string };
  assert.equal(targetBootstrap.projectId, targetId);

  const restricted = await request("/api/project-runtime-settings", "PATCH", { projectId: permissionProjectId, executionMode: "project-isolated" });
  assert.equal(restricted.response.status, 200, JSON.stringify(restricted.value));
  assert.equal((await request("/api/default-cwd", "POST", { permissionProjectId })).response.status, 403);
  assert.equal((await request("/api/projects", "POST", { path: join(root, "denied"), name: "Denied", permissionProjectId })).response.status, 403);
  assert.equal((await request("/api/project-delete", "POST", { projectId: targetId, mode: "keepData", permissionProjectId })).response.status, 403);

  assert.equal((await request("/api/project-name", "POST", { projectId: targetId, name: "Denied", permissionProjectId })).response.status, 403);
  assert.equal((await request("/api/project-name", "POST", { projectId: targetId, name: "Denied" })).response.status, 400);
  await request("/api/project-runtime-settings", "PATCH", { projectId: permissionProjectId, executionMode: "host-unrestricted" });
  const renamed = await request("/api/project-name", "POST", { projectId: targetId, name: "Renamed", permissionProjectId });
  assert.equal(renamed.response.status, 200, JSON.stringify(renamed.value));
  const projects = await (await fetch(origin + "/api/projects")).json() as { projects: Array<{ id: string; name: string }> };
  assert.equal(projects.projects.find(project => project.id === targetId)?.name, "Renamed");

  const deleted = await request("/api/project-delete", "POST", { projectId: targetId, mode: "keepData", permissionProjectId });
  assert.equal(deleted.response.status, 200, JSON.stringify(deleted.value));
  assert.equal((await fetch(`${origin}/api/bootstrap?projectId=${encodeURIComponent(targetId)}`)).status, 404);
  const recreated = await request("/api/projects", "POST", { path: targetPath, name: "Recreated", permissionProjectId });
  assert.equal(recreated.response.status, 200, JSON.stringify(recreated.value));
});
