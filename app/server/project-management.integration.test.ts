import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { openControlPlane } from "../core/control-plane/index.ts";
import { projectSessionDir } from "../core/paths.ts";
import { defaultRunnerConfig } from "../core/security/runner-config.ts";
import { provisionProjects } from "../../tests/fixtures/control-plane.ts";
import { ownerClient } from "../../tests/fixtures/owner-client.ts";
import { authCookieName } from "./auth-cookie.ts";

test("local owner can manage projects from isolated projects; unverified isolation creates local projects", { timeout: 45_000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-project-management-"));
  const home = join(root, "home"), targetPath = join(root, "target");
  mkdirSync(home, { recursive: true });
  mkdirSync(targetPath);
  provisionProjects(home, [{
    id: "default", name: "Default", path: join(home, "default"), summary: "Default", executionMode: "host-unrestricted"
  }]);
  if (process.platform === "win32") {
    // This suite verifies HTTP permissions without depending on a local WSL Docker daemon.
    writeFileSync(join(home, ".pi", "pinory", "security-runner.json"), JSON.stringify({
      ...defaultRunnerConfig, wslDistribution: `pinory-test-${process.pid}-unused`
    }));
  }
  const reservation = createServer();
  reservation.listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const port = (reservation.address() as { port: number }).port;
  const systemConfig = join(root, "pinory.system.json");
  writeFileSync(systemConfig, JSON.stringify({commercial:true}));
  await new Promise<void>(resolve => reservation.close(() => resolve()));
  const child = spawn(process.execPath, ["--experimental-strip-types", fileURLToPath(new URL("./server.ts", import.meta.url))], {
    env: { ...process.env, PINORY_HOME: home, PINORY_RUNTIME_HOME: join(root, "runtime"), PINORY_CACHE_DIR: join(root, "cache"),
      PINORY_SYSTEM_CONFIG: systemConfig, PINORY_HOST: "127.0.0.1", PINORY_PORT: String(port), PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1" },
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
  const accountConnection = "/api/platform/connection?projectId=default";
  const cancelConnection = "/api/platform/connection/personal.unused?projectId=default";
  const ownerConnection = await request(accountConnection, "GET");
  assert.equal(ownerConnection.value.canManageBinding, true);
  const foreignOrigin = await fetch(origin + cancelConnection, {
    method: "DELETE", headers: { origin: "https://other.example.test" }
  });
  assert.equal(foreignOrigin.status, 403);
  assert.equal((await request(cancelConnection, "DELETE")).response.status, 200);

  const bootstrap = await (await fetch(origin + "/api/bootstrap")).json() as { projectId: string; projects: Array<{ id: string; executionMode: string }> };
  assert.equal(bootstrap.projectId, bootstrap.projects[0]!.id);
  assert.equal(bootstrap.projects[0]!.executionMode, "host-unrestricted");
  const health = await (await fetch(origin + "/api/health")).json() as Record<string, unknown>;
  assert.equal("defaultProjectPath" in health, false);
  assert.equal((await fetch(`${origin}/api/bootstrap?projectId=unknown-project`)).status, 404);
  const permissionProjectId = bootstrap.projects[0]!.id;
  const created = await request("/api/projects", "POST", { path: targetPath, name: "Target", permissionProjectId });
  assert.equal(created.response.status, 200, JSON.stringify(created.value));
  assert.equal((created.value.project as { executionMode: string }).executionMode, "host-unrestricted");
  const targetId = (created.value.project as { id: string }).id;
  const targetBootstrap = await (await fetch(`${origin}/api/bootstrap?projectId=${encodeURIComponent(targetId)}`)).json() as { projectId: string; agentId: string };
  assert.equal(targetBootstrap.projectId, targetId);
  const providerUrl = `/api/browser-provider?projectId=${targetId}`;
  assert.deepEqual((await request(providerUrl, "GET")).value, { selected: null, candidates: [] });
  assert.equal((await request(providerUrl, "PUT", {})).response.status, 400);
  assert.equal((await request(providerUrl, "PUT", { choice: { id: "missing", binding: "stale" } })).response.status, 409);
  assert.equal((await request(providerUrl, "PUT", { choice: null })).response.status, 200);

  const firstMapping = { ".pdf": "app:first-reader" }, secondMapping = { ".pdf": "app:second-reader" };
  assert.equal((await request("/api/file-associations", "PATCH", { patch: firstMapping })).response.status, 400);
  assert.equal((await request("/api/file-associations", "PATCH", { projectId: "unknown-project", patch: firstMapping })).response.status, 404);
  assert.equal((await request("/api/file-associations", "PATCH", { projectId: permissionProjectId, patch: firstMapping })).response.status, 200);
  assert.equal((await request("/api/file-associations", "PATCH", { projectId: targetId, patch: secondMapping })).response.status, 200);
  assert.deepEqual((await request(`/api/file-associations?projectId=${permissionProjectId}`, "GET")).value.associations, firstMapping);
  assert.deepEqual((await request(`/api/file-associations?projectId=${targetId}`, "GET")).value.associations, secondMapping);
  assert.equal((await request("/api/file-associations", "PATCH", { projectId: targetId, patch: { ".pdf": null } })).response.status, 200);
  assert.deepEqual((await request(`/api/file-associations?projectId=${permissionProjectId}`, "GET")).value.associations, firstMapping);
  assert.deepEqual((await request(`/api/file-associations?projectId=${targetId}`, "GET")).value.associations, {});

  const scope = `projectId=${permissionProjectId}`;
  const cwd = join(home, "default");
  const sessionRequest = (id: string, method: string, body?: unknown) => request(`/api/sessions/${id}?${scope}`, method, body);
  assert.equal((await request(`/api/agent/new?${scope}`, "POST", { createOnly: true })).response.status, 400);
  const createdSessions = await Promise.all(Array.from({ length: 2 }, () => request(`/api/agent/new?${scope}`, "POST", { cwd, createOnly: true })));
  for (const session of createdSessions) assert.equal(session.response.status, 200, JSON.stringify(session.value));
  assert.notEqual(createdSessions[0]!.value.sessionId, createdSessions[1]!.value.sessionId);

  const content = [
    { type: "session", version: 3, id: "source-session", timestamp: new Date().toISOString(), cwd },
    { type: "message", id: "entry", parentId: null, timestamp: new Date().toISOString(),
      message: { role: "user", content: "Release audit session fixture", timestamp: Date.now() } },
  ].map(entry => JSON.stringify(entry)).join("\n") + "\n";
  const invalid = await request(`/api/sessions/import?${scope}`, "POST", { projectId: permissionProjectId, content: "invalid" });
  assert.equal(invalid.response.status, 400);
  assert.match(String(invalid.value.error), /会话文件缺少消息/);
  assert.ok(targetBootstrap.agentId);
  const blockedSessionDir = projectSessionDir(targetPath, targetBootstrap.agentId);
  mkdirSync(dirname(blockedSessionDir), { recursive: true });
  writeFileSync(blockedSessionDir, "fixture blocking directory creation");
  try {
    const failed = await request(`/api/sessions/import?projectId=${targetId}`, "POST", { projectId: targetId, content });
    assert.equal(failed.response.status, 500);
    assert.deepEqual(failed.value, { error: "服务器内部错误" });
  } finally { rmSync(blockedSessionDir); }
  const imported = await request("/api/sessions/import", "POST", { projectId: permissionProjectId, content });
  assert.equal(imported.response.status, 200, JSON.stringify(imported.value));
  const sessionId = String(imported.value.sessionId);
  assert.equal((await request(`/api/sessions/${sessionId}?projectId=${targetId}`, "DELETE")).response.status, 404);
  assert.equal((await sessionRequest(sessionId, "PATCH", { name: "Renamed fixture" })).response.status, 200);
  const downloaded = await fetch(`${origin}/api/sessions/${sessionId}/export?${scope}&format=jsonl`);
  assert.equal(downloaded.status, 200, await downloaded.clone().text());
  const bytes = Buffer.from(await downloaded.arrayBuffer());
  assert.equal(Number(downloaded.headers.get("content-length")), bytes.length);
  assert.match(bytes.toString(), /Release audit session fixture/);
  const htmlExport = await fetch(`${origin}/api/sessions/${sessionId}/export?${scope}`);
  assert.equal(htmlExport.status, 200, `${await htmlExport.clone().text()}\n${output}`);
  assert.match(htmlExport.headers.get("content-type") ?? "", /^text\/html/);
  const htmlBytes = Buffer.from(await htmlExport.arrayBuffer());
  assert.equal(Number(htmlExport.headers.get("content-length")), htmlBytes.length);
  assert.match(htmlBytes.toString(), /<!doctype html>/i);
  assert.equal((await sessionRequest(sessionId, "GET")).response.status, 200);
  const archived = await sessionRequest(sessionId, "DELETE");
  assert.equal(archived.response.status, 200, JSON.stringify(archived.value));
  assert.ok(existsSync(String(archived.value.archivedPath)));
  assert.equal((await sessionRequest(sessionId, "GET")).response.status, 404);

  const restricted = await request("/api/project-runtime-settings", "PATCH", { projectId: permissionProjectId, executionMode: "project-isolated" });
  assert.equal(restricted.response.status, 200, JSON.stringify(restricted.value));
  assert.equal((await request(accountConnection, "GET")).response.status, 403);
  assert.equal((await request("/api/default-cwd", "POST", { permissionProjectId })).response.status, 200);
  const isolatedProjectManagementPath = join(root, "managed-from-isolated");
  mkdirSync(isolatedProjectManagementPath);
  const managedFromIsolated = await request("/api/projects", "POST", {
    path: isolatedProjectManagementPath, name: "Managed from isolated", permissionProjectId
  });
  assert.equal(managedFromIsolated.response.status, 200, JSON.stringify(managedFromIsolated.value));
  const isolatedManagedId = (managedFromIsolated.value.project as { id: string }).id;
  assert.equal((managedFromIsolated.value.project as { executionMode: string }).executionMode, "host-unrestricted");
  assert.equal((await request("/api/project-name", "POST", {
    projectId: isolatedManagedId, name: "Renamed while isolated", permissionProjectId
  })).response.status, 200);
  assert.equal((await request("/api/project-delete", "POST", {
    projectId: isolatedManagedId, mode: "keepData", permissionProjectId
  })).response.status, 200);

  assert.equal((await request("/api/project-name", "POST", { projectId: targetId, name: "Denied" })).response.status, 400);
  const unrestricted = await request("/api/project-runtime-settings", "PATCH", { projectId: permissionProjectId, executionMode: "host-unrestricted" });
  assert.equal(unrestricted.response.status, 200, JSON.stringify(unrestricted.value));
  const renamed = await request("/api/project-name", "POST", { projectId: targetId, name: "Renamed", permissionProjectId });
  assert.equal(renamed.response.status, 200, JSON.stringify(renamed.value));
  const projects = await (await fetch(origin + "/api/projects")).json() as { projects: Array<{ id: string; name: string }> };
  assert.equal(projects.projects.find(project => project.id === targetId)?.name, "Renamed");

  const deleted = await request("/api/project-delete", "POST", { projectId: targetId, mode: "keepData", permissionProjectId });
  assert.equal(deleted.response.status, 200, JSON.stringify(deleted.value));
  assert.equal((await fetch(`${origin}/api/bootstrap?projectId=${encodeURIComponent(targetId)}`)).status, 404);
  const recreated = await request("/api/projects", "POST", { path: targetPath, name: "Recreated", permissionProjectId });
  assert.equal(recreated.response.status, 200, JSON.stringify(recreated.value));

  // Seed two already validated account sessions for the same project.
  const sharedProjectId = (recreated.value.project as { id: string }).id;
  const sharedIsolation = await request("/api/project-runtime-settings", "PATCH", {
    projectId: sharedProjectId, executionMode: "project-isolated"
  });
  assert.equal(sharedIsolation.response.status, 200, JSON.stringify(sharedIsolation.value));
  const plane = openControlPlane(join(home, ".pi", "pinory", "control.sqlite"));
  const memberToken = (userId: string) => plane.identity.createExternalSession({
    userId, subject: userId, username: userId, issuer: "https://accounts.example.test", projectIds: [sharedProjectId], access: {}
  }, () => "unused-for-validated-session").token;
  let firstMember: string, secondMember: string;
  try {
    firstMember = memberToken("member-one");
    secondMember = memberToken("member-two");
  } finally {
    plane.database.close();
  }
  const memberRequest = (token: string, path: string, method = "GET", body?: Record<string, unknown>) =>
    globalThis.fetch(origin + path, {
      method,
      headers: { cookie: `${authCookieName}=${token}`, origin, ...(body ? { "content-type": "application/json" } : {}) },
      body: body && JSON.stringify(body)
    });
  const memberConnection = "/api/platform/connection?projectId=" + sharedProjectId;
  const memberCancel = "/api/platform/connection/personal.unused?projectId=" + sharedProjectId;
  assert.equal((await memberRequest(firstMember, memberConnection)).status, 403);
  for (const mode of ["personal", "managed"]) {
    const response = await memberRequest(firstMember, memberConnection, "POST", { mode, address: "https://accounts.example.test" });
    assert.equal(response.status, 403);
    assert.match((await response.json()).error, /只有本机所有者/);
  }
  assert.equal((await memberRequest(firstMember, memberCancel)).status, 403);
  assert.equal((await memberRequest(firstMember, memberCancel, "DELETE")).status, 403);
  assert.equal((await memberRequest(firstMember, "/api/platform/accounts/unused?projectId=" + sharedProjectId, "DELETE")).status, 403);

  const updateApproval = (token: string, patch: Record<string, unknown>) =>
    memberRequest(token, "/api/project-runtime-settings", "PATCH", { projectId: sharedProjectId, ...patch });
  const saved = await updateApproval(firstMember, { approvalMode: "manual", approvalTimeoutMs: 120_000 });
  assert.equal(saved.status, 200, await saved.text());
  const readSettings = () => memberRequest(secondMember, `/api/config-summary?projectId=${sharedProjectId}`);
  const sharedSettings = await (await readSettings()).json();
  assert.equal(sharedSettings.executionMode, "project-isolated");
  assert.equal(sharedSettings.approvalMode, "manual");
  assert.equal(sharedSettings.approvalTimeoutMs, 120_000);

  const denied = await updateApproval(firstMember, { executionMode: "host-unrestricted", approvalMode: "trusted" });
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).error, "执行模式由账号系统管理员设置");
  const unchanged = await (await readSettings()).json();
  assert.equal(unchanged.executionMode, "project-isolated");
  assert.equal(unchanged.approvalMode, "manual");
  assert.equal((await updateApproval(firstMember, { projectId: permissionProjectId, approvalMode: "manual" })).status, 404);
  assert.equal((await memberRequest(firstMember, "/api/security/runner-status")).status, 403);
});
