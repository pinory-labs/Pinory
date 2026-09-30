import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("HTTP approval unlocks inline, preserves failed requests, reuses task grants and revokes on end", { timeout: 60_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "piagentui-approval-http-"));
  mkdirSync(join(root, ".pi"));
  writeFileSync(join(root, ".pi", "settings.json"), JSON.stringify({ plugins: { entries: {
    "pi-secrets-local": { enabled: true }, "pi-browser-automation": { enabled: true }
  } } }));
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = (socket.address() as { port: number }).port;
  await new Promise<void>((resolve) => socket.close(() => resolve()));
  const child = spawn(process.execPath, ["--experimental-strip-types", "--input-type=module", "--eval", `
    await import(${JSON.stringify(new URL("./server.ts", import.meta.url).href)});
    const { secretBroker } = await import(${JSON.stringify(new URL("../core/secret-broker.ts", import.meta.url).href)});
    const { listProjects } = await import(${JSON.stringify(new URL("../core/project-store.ts", import.meta.url).href)});
    const project = listProjects()[0];
    const token = secretBroker().registerRuntime({ projectId: project.id, projectPath: project.path,
      pluginId: "pi-browser-automation", runtimeId: "test-runtime",
      permissions: [{ provider: "local", actions: ["browser_type", "api_auth"] }] });
    process.send({ projectId: project.id, token });
  `], { env: { ...process.env, PIAGENTUI_HOME: root, PIAGENTUI_PORT: String(port), PIAGENTUI_HOST: "127.0.0.1", PIAGENTUI_SECRET_BROKER_URL: `http://127.0.0.1:${port}` }, stdio: ["ignore", "pipe", "pipe", "ipc"] });
  let log = "";
  child.stdout!.on("data", (chunk) => { log += String(chunk); });
  child.stderr!.on("data", (chunk) => { log += String(chunk); });
  const ready = await Promise.race([
    once(child, "message").then(([message]) => message as { projectId: string; token: string }),
    once(child, "exit").then(() => { throw new Error("Isolated test server failed to start"); }),
    new Promise<never>((_, reject) => { const timer = setTimeout(() => reject(new Error("Isolated test server startup timed out")), 15_000); timer.unref(); })
  ]).catch(async (error) => {
    if (child.exitCode === null) { child.kill(); await once(child, "exit"); }
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    throw error;
  });
  const base = `http://127.0.0.1:${port}`;
  const api = (path: string, body?: unknown, worker = false) => fetch(base + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", ...(worker ? { authorization: `Bearer ${ready.token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  const manage = (method: string, payload = {}) => api("/api/secrets/provider/manage", { projectId: ready.projectId, provider: "local", method, payload });
  let nonce = 0;
  let browser: import("playwright").Browser | undefined;
  try {
    assert.equal((await manage("create", { password: "test master password" })).status, 200);
    const added = await (await manage("add", { label: "Test service", username: "test-user", secret: "test-private-value" })).json();
    const secretRef = added.entry.secretRef;
    await manage("lock");
    const task = (await (await api("/api/_secret-broker/task/start", { runtimeId: "test-runtime" }, true)).json()).task;
    const create = async (field: string, action = "browser_type", taskId = task.id) => {
      const requestNonce = `test_nonce_${++nonce}_123456789`;
      const response = await api("/api/_secret-broker/request", { projectId: ready.projectId, pluginId: "pi-browser-automation", runtimeId: "test-runtime", secretRef, field, action, taskId, ...(action === "browser_type" ? { origin: "https://example.test" } : {}), nonce: requestNonce }, true);
      assert.equal(response.status, 202);
      const { request } = await response.json();
      return { request, consume: () => api("/api/_secret-broker/consume", { runtimeId: "test-runtime", requestId: request.id, nonce: requestNonce }, true) };
    };
    const username = await create("username");
    const path = `/api/secrets/pending/${username.request.id}`;
    const detail = await api(`${path}?projectId=${ready.projectId}`);
    assert.match(detail.headers.get("cache-control") ?? "", /no-store/);
    assert.deepEqual((await detail.json()).providerStatus, { requiresUnlock: true });
    for (const password of [undefined, "incorrect password"]) {
      assert.equal((await api(`${path}/confirm`, { projectId: ready.projectId, password })).status, 400);
      assert.equal((await (await api(`/api/secrets/pending?projectId=${ready.projectId}`)).json()).requests.length, 1);
    }
    const approved = await api(`${path}/confirm`, { projectId: ready.projectId, password: "test master password" });
    assert.equal(approved.status, 200);
    assert.equal((await approved.text()).includes("test master password"), false);
    for (const [entry, value] of [[username, "test-user"], [await create("secret"), "test-private-value"]] as const) {
      const lease = await (await entry.consume()).json();
      assert.equal(lease.value, value);
      await api("/api/_secret-broker/release", { runtimeId: "test-runtime", leaseId: lease.leaseId }, true);
    }
    await manage("lock");
    const afterLock = await create("secret");
    assert.equal((await afterLock.consume()).status, 409);
    await api("/api/_secret-broker/task/end", { runtimeId: "test-runtime", taskId: task.id }, true);
    assert.equal((await afterLock.consume()).status, 404);

    // Opt-in real UI checks use the built app and an entirely temporary vault.
    if (process.env.PIAGENTUI_BROWSER_TESTS === "1") {
      const { chromium } = await import("playwright");
      browser = await chromium.launch({ headless: true });
      const page = await browser.newPage();
      const pageErrors: string[] = [];
      page.on("pageerror", (error) => pageErrors.push(error.message));
      await page.goto(base);
      const uiTask = (await (await api("/api/_secret-broker/task/start", { runtimeId: "test-runtime" }, true)).json()).task;
      const uiPending = await create("secret", "api_auth", uiTask.id);
      const dialog = page.getByRole("dialog", { name: "使用凭据" });
      await dialog.waitFor({ state: "visible", timeout: 20_000 });
      assert.equal(await dialog.getByText("目标网站", { exact: true }).count(), 0);
      await dialog.getByLabel("保险库主密码").fill("incorrect password");
      await dialog.getByRole("button", { name: "解锁并允许" }).click();
      await dialog.getByRole("alert").waitFor();
      assert.equal(await dialog.getByLabel("保险库主密码").inputValue(), "");
      await dialog.getByLabel("保险库主密码").fill("test master password");
      await dialog.getByRole("button", { name: "解锁并允许" }).click();
      await dialog.waitFor({ state: "hidden" });
      assert.equal((await uiPending.consume()).status, 200);
      await api("/api/_secret-broker/task/end", { runtimeId: "test-runtime", taskId: uiTask.id }, true);
      const unlockedTask = (await (await api("/api/_secret-broker/task/start", { runtimeId: "test-runtime" }, true)).json()).task;
      const denied = await create("secret", "api_auth", unlockedTask.id);
      await dialog.waitFor({ state: "visible" });
      assert.equal(await dialog.getByLabel("保险库主密码").count(), 0);
      await page.route("**/api/secrets/pending/*/confirm", (route) => route.abort("failed"), { times: 1 });
      await dialog.getByRole("button", { name: "允许本次任务使用" }).click();
      await dialog.getByRole("alert").waitFor();
      assert.match(await dialog.getByRole("alert").innerText(), /请重试/);
      // A slow poll started before denial must not reopen the completed dialog.
      let releaseDetail!: () => void;
      let detailReady!: () => void;
      const detailGate = new Promise<void>((resolve) => { releaseDetail = resolve; });
      const detailStarted = new Promise<void>((resolve) => { detailReady = resolve; });
      await page.route("**/api/secrets/pending/*?projectId=*", async (route) => {
        const snapshot = await route.fetch();
        detailReady();
        await detailGate;
        await route.fulfill({ response: snapshot });
      }, { times: 1 });
      await detailStarted;
      await dialog.getByRole("button", { name: "拒绝" }).click();
      await dialog.waitFor({ state: "hidden" });
      assert.equal((await denied.consume()).status, 404);
      releaseDetail();
      await assert.rejects(dialog.waitFor({ state: "visible", timeout: 1000 }), /Timeout/);
      await create("secret", "api_auth", unlockedTask.id);
      await dialog.waitFor({ state: "visible" });
      await api("/api/_secret-broker/task/end", { runtimeId: "test-runtime", taskId: unlockedTask.id }, true);
      await dialog.waitFor({ state: "hidden" });
      assert.deepEqual(pageErrors, []);
    }
    for (const sensitive of ["test master password", "test-user", "test-private-value", "incorrect password"]) assert.equal(log.includes(sensitive), false);
  } finally {
    await browser?.close();
    if (child.exitCode === null) { child.kill(); await once(child, "exit"); }
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
