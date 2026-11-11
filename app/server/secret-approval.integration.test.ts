import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ownerClient } from "../../tests/fixtures/owner-client.ts";

test("HTTP permissions share credential grants, enforce scope and modes, and support grouped revocation", { timeout: 120_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-approval-http-"));
  mkdirSync(join(root, ".pi"));
  writeFileSync(join(root, ".pi", "settings.json"), JSON.stringify({ plugins: { entries: {
    "pi-secrets-local": { enabled: true }
  } } }));
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = (socket.address() as { port: number }).port;
  await new Promise<void>((resolve) => socket.close(() => resolve()));
  const child = spawn(process.execPath, ["--experimental-strip-types", "--input-type=module", "--eval", `
    await import(${JSON.stringify(new URL("./server.ts", import.meta.url).href)});
    const { secretBroker } = await import(${JSON.stringify(new URL("../core/secret-broker.ts", import.meta.url).href)});
    const { listProjects, addProject } = await import(${JSON.stringify(new URL("../core/project-store.ts", import.meta.url).href)});
    const { userInputs } = await import(${JSON.stringify(new URL("../core/user-input.ts", import.meta.url).href)});
    const { mkdirSync } = await import("node:fs");
    const project = listProjects()[0];
    mkdirSync(project.path + "/other", { recursive: true });
    const other = addProject(project.path + "/other", "Other project");
    const token = secretBroker().registerRuntime({ projectId: project.id, projectPath: project.path,
      pluginId: "pinory-browser", runtimeId: "test-runtime",
      chain: [{ kind: "project", id: project.path }, { kind: "app", id: "pinory-browser" }],
      permissions: [{ provider: "local", actions: ["browser_type", "api_auth"] }] });
    process.on("message", message => {
      if (message.kind !== "input") return;
      const result = userInputs.request({ projectId: project.id, projectDir: project.path, extensionId: "input-fixture", extensionKind: "plugin", sessionId: "input-session" }, {
        title: "验证本地输入", fields: [{ id: "secret", label: "本次密码", type: "password" }], timeoutMs: message.timeoutMs
      });
      process.send({ kind: "input-started", id: userInputs.list(project.id).at(-1).id });
      void result.then(values => {
        const correct = values.secret === "private-input-fixture";
        values.secret = "";
        process.send({ kind: "input-ended", accepted: true, correct });
      }, () => process.send({ kind: "input-ended", accepted: false }));
    });
    process.send({ projectId: project.id, projectPath: project.path, otherProjectId: other.id, token });
  `], { env: { ...process.env, PINORY_HOME: root, PINORY_PORT: String(port), PINORY_HOST: "127.0.0.1", PINORY_SECRET_BROKER_URL: `http://127.0.0.1:${port}` }, stdio: ["ignore", "pipe", "pipe", "ipc"] });
  let log = "";
  child.stdout!.on("data", (chunk) => { log += String(chunk); });
  child.stderr!.on("data", (chunk) => { log += String(chunk); });
  const ready = await Promise.race([
    once(child, "message").then(([message]) => message as { projectId: string; projectPath: string; otherProjectId: string; token: string }),
    once(child, "exit").then(() => { throw new Error("Isolated test server failed to start"); }),
    new Promise<never>((_, reject) => { const timer = setTimeout(() => reject(new Error("Isolated test server startup timed out")), 15_000); timer.unref(); })
  ]).catch(async (error) => {
    if (child.exitCode === null) { child.kill(); await once(child, "exit"); }
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    throw error;
  });
  const base = `http://127.0.0.1:${port}`;
  const authenticatedFetch = await ownerClient(base);
  const api = (path: string, body?: unknown, worker = false, method = body === undefined ? "GET" : "POST") => (worker ? fetch : authenticatedFetch)(base + path, {
    method,
    headers: { "content-type": "application/json", ...(worker ? { authorization: `Bearer ${ready.token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  const manage = (method: string, payload = {}) => api("/api/secrets/provider/manage", { projectId: ready.projectId, provider: "local", method, payload });
  const input = async (timeoutMs: number | null = null) => {
    const started = once(child, "message");
    child.send({ kind: "input", timeoutMs });
    const [message] = await started;
    assert.equal(message.kind, "input-started");
    return message.id as string;
  };
  let nonce = 0;
  let browser: import("playwright").Browser | undefined;
  let page: import("playwright").Page | undefined;
  const pageErrors: string[] = [];
  try {
    const inputId = await input();
    const inputList = await api(`/api/interactions/pending?projectId=${ready.projectId}`);
    assert.match(inputList.headers.get("cache-control") ?? "", /no-store/);
    assert.equal((await inputList.json()).requests.length, 1);
    assert.equal((await (await api(`/api/interactions/pending?projectId=${ready.otherProjectId}`)).json()).requests.length, 0);
    assert.equal((await api(`/api/interactions/pending/${inputId}/submit`, { projectId: ready.otherProjectId, values: { secret: "private-input-fixture" } })).status, 410);
    const invalidInput = await api(`/api/interactions/pending/${inputId}/submit`, { projectId: ready.projectId, values: { secret: 42 } });
    assert.equal(invalidInput.status, 400);
    const inputCompleted = once(child, "message");
    const submitted = await api(`/api/interactions/pending/${inputId}/submit`, { projectId: ready.projectId, values: { secret: "private-input-fixture" } });
    assert.equal(submitted.status, 200);
    assert.equal((await submitted.text()).includes("private-input-fixture"), false);
    assert.deepEqual((await inputCompleted)[0], { kind: "input-ended", accepted: true, correct: true });
    assert.equal((await api(`/api/interactions/pending/${inputId}/submit`, { projectId: ready.projectId, values: { secret: "late" } })).status, 410);
    assert.equal((await manage("create", { password: "test master password" })).status, 200);
    const added = await (await manage("add", { label: "Test service", username: "test-user", secret: "test-private-value" })).json();
    const secretRef = added.entry.secretRef;
    await manage("lock");
    const task = (await (await api("/api/_secret-broker/task/start", { runtimeId: "test-runtime" }, true)).json()).task;
    const create = async (field: string, action = "browser_type", taskId: string | null = task.id, ref = secretRef) => {
      const requestNonce = `test_nonce_${++nonce}_123456789`;
      const response = await api("/api/_secret-broker/request", { projectId: ready.projectId, pluginId: "pinory-browser", runtimeId: "test-runtime", secretRef: ref, field, action, ...(taskId ? { taskId } : {}), ...(action === "browser_type" ? { origin: "https://example.test" } : {}), nonce: requestNonce }, true);
      assert.equal(response.status, 202);
      const { request } = await response.json();
      return { request, consume: () => api("/api/_secret-broker/consume", { runtimeId: "test-runtime", requestId: request.id, nonce: requestNonce }, true) };
    };
    const username = await create("username"), password = await create("secret");
    const setSourceChoice=(choice:string)=>api('/api/workspace',{projectId:ready.projectId,action:'permission',source:{kind:'app',id:'pinory-browser'},category:'credentials',choice});
    const path = `/api/secrets/pending/${username.request.id}`;
    const detail = await api(`${path}?projectId=${ready.projectId}`);
    assert.match(detail.headers.get("cache-control") ?? "", /no-store/);
    const detailValue = await detail.json();
    assert.equal(detail.status, 200, JSON.stringify(detailValue));
    assert.deepEqual(detailValue.providerStatus, { requiresUnlock: true, label: "项目凭据保险库" });
    assert.deepEqual(detailValue.request.approvalFields, ["username", "secret"]);
    for (const password of [undefined, "incorrect password"]) {
      assert.equal((await api(`${path}/confirm`, { projectId: ready.projectId, password })).status, 400);
      assert.equal((await (await api(`/api/secrets/pending?projectId=${ready.projectId}`)).json()).requests.length, 1);
    }
    const approved = await api(`${path}/confirm`, { projectId: ready.projectId, password: "test master password", scope: "task", fields: ["username", "secret"] });
    assert.equal(approved.status, 200);
    assert.equal((await approved.text()).includes("test master password"), false);
    for (const [entry, value] of [[username, "test-user"], [password, "test-private-value"]] as const) {
      const lease = await (await entry.consume()).json();
      assert.equal(lease.value, value);
      await api("/api/_secret-broker/release", { runtimeId: "test-runtime", leaseId: lease.leaseId }, true);
    }
    await manage("lock");
    const afterLock = await create("secret");
    assert.equal((await afterLock.consume()).status, 409);
    const afterLockDialogs = (await (await api(`/api/secrets/pending?projectId=${ready.projectId}`)).json()).requests;
    assert.equal(afterLockDialogs.length, 1);
    assert.equal(afterLockDialogs[0].kind, "unlock");
    await api("/api/_secret-broker/task/end", { runtimeId: "test-runtime", taskId: task.id }, true);
    assert.equal((await afterLock.consume()).status, 404);
    assert.equal((await (await api(`/api/secrets/pending?projectId=${ready.projectId}`)).json()).requests.length, 0);

    // Opt-in real UI checks use the built app and an entirely temporary vault.
    if (process.env.PINORY_BROWSER_TESTS === "1") {
      const { chromium } = await import("playwright");
      browser = await chromium.launch({ headless: true, executablePath: process.env.PINORY_BROWSER_TEST_EXECUTABLE });
      page = await browser.newPage();
      const login = await authenticatedFetch(base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: "test-owner", password: "temporary test password" }) });
      const cookie = login.headers.get("set-cookie")!.split(";")[0]!.split("=");
      await page.context().addCookies([{ name: cookie[0]!, value: cookie[1]!, url: base }]);
      page.on("pageerror", (error) => pageErrors.push(error.message));
      await page.addInitScript(projectId => localStorage.setItem("pinory.activeProjectId", projectId), ready.projectId);
      await page.goto(base);
      // The registered runtime is sufficient; no plugin-list consumer is needed to show approval.
      const uiTask = (await (await api("/api/_secret-broker/task/start", { runtimeId: "test-runtime" }, true)).json()).task;
      const uiPending = await create("secret", "api_auth", uiTask.id);
      const dialog = page.getByRole("dialog", { name: "使用凭据" });
      await dialog.waitFor({ state: "visible", timeout: 20_000 });
      assert.equal(await dialog.getByLabel('凭据授权范围').count(),1,'Credential bindings expose their actual scope');
      assert.equal(await dialog.getByText("目标网站", { exact: true }).count(), 0);
      for (const width of [320, 390, 1280]) {
        await page.setViewportSize({ width, height: 850 });
        const size = await dialog.evaluate(element => ({ width: element.clientWidth, scrollWidth: element.scrollWidth }));
        assert.ok(size.scrollWidth <= size.width + 1, `Credential dialog overflows at ${width}px`);
        for (const element of await dialog.locator("select, button, input").all()) {
          const box = await element.boundingBox();
          assert.ok(box && box.x >= 0 && box.x + box.width <= width, `Credential action is outside viewport at ${width}px`);
        }
        if (process.env.PINORY_PERMISSION_SCREENSHOT_DIR) await page.screenshot({ path: join(process.env.PINORY_PERMISSION_SCREENSHOT_DIR, `permission-credentials-${width}.png`) });
      }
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
      await setSourceChoice('ask');
      const denied = await create("secret", "api_auth", unlockedTask.id);
      await dialog.waitFor({ state: "visible" });
      assert.equal(await dialog.getByLabel("保险库主密码").count(), 0);
      await page.route("**/api/secrets/pending/*/confirm", (route) => route.abort("failed"), { times: 1 });
      await dialog.getByRole("button", { name: "允许", exact: true }).click();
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
      await dialog.getByRole("button", { name: "拒绝", exact: true }).click();
      await dialog.waitFor({ state: "hidden" });
      assert.equal((await denied.consume()).status, 404);
      releaseDetail();
      await assert.rejects(dialog.waitFor({ state: "visible", timeout: 1000 }), /Timeout/);
      await setSourceChoice('ask');
      await create("secret", "api_auth", unlockedTask.id);
      await dialog.waitFor({ state: "visible" });
      await api("/api/_secret-broker/task/end", { runtimeId: "test-runtime", taskId: unlockedTask.id }, true);
      await dialog.waitFor({ state: "hidden" });
      await setSourceChoice('default');
    }

    // Scope validation happens before unlocking, and project grants outlive a business task.
    await manage("lock");
    const noTask = await create("secret", "api_auth", null);
    for (const scope of ["invalid", "task"]) {
      assert.equal((await api(`/api/secrets/pending/${noTask.request.id}/confirm`, { projectId: ready.projectId, scope, password: "test master password" })).status, 400);
      assert.equal((await (await api(`/api/secrets/pending/${noTask.request.id}?projectId=${ready.projectId}`)).json()).providerStatus.requiresUnlock, true);
    }
    assert.equal((await api(`/api/secrets/pending/${noTask.request.id}/deny`, { projectId: ready.projectId })).status, 200);
    const projectTask = (await (await api("/api/_secret-broker/task/start", { runtimeId: "test-runtime" }, true)).json()).task;
    const projectPending = await create("secret", "api_auth", projectTask.id);
    assert.equal((await api(`/api/secrets/pending/${projectPending.request.id}/confirm`, { projectId: ready.projectId, scope: "project", password: "test master password" })).status, 200);
    const grants = (await (await api(`/api/security/grants?projectId=${ready.projectId}`)).json()).grants;
    const credentialGrant = grants.find((grant: { category: string; scope: string }) => grant.category === "credentials" && grant.scope === "project");
    assert.ok(credentialGrant);
    assert.equal(credentialGrant.owner.kind, "app");
    assert.equal(credentialGrant.owner.id, "pinory-browser");
    assert.equal(credentialGrant.projectId, ready.projectId);
    assert.equal((await projectPending.consume()).status, 200);
    await api("/api/_secret-broker/task/end", { runtimeId: "test-runtime", taskId: projectTask.id }, true);
    const otherRef = (await (await manage("add", { label: "Another service", username: "other-user", secret: "other-test-private-value" })).json()).entry.secretRef;
    const nextTask = (await (await api("/api/_secret-broker/task/start", { runtimeId: "test-runtime" }, true)).json()).task;
    const anotherAccount = await create("username", "browser_type", nextTask.id, otherRef);
    assert.equal((await anotherAccount.consume()).status, 409, "Another account, action and field require a new binding");
    assert.equal((await api(`/api/secrets/pending/${anotherAccount.request.id}/deny`, {projectId:ready.projectId})).status, 200);

    if (page) {
      await page.getByRole("button", { name: "设置", exact: true }).click();
      await page.getByRole("navigation",{name:'设置分类'}).getByRole("button", { name: "权限", exact: true }).click();
      const permissions = page.getByRole("region", { name: "权限",exact:true });
      await permissions.waitFor({ state: "visible" });
      await permissions.locator(".security-grants > summary").click();
      const group = permissions.locator(".security-grant-group").filter({ hasText: "pinory-browser" });
      await group.waitFor();
      const rows = group.locator(".security-grant-row").filter({ hasText: "使用受保护的凭据" });
      assert.equal(await rows.count(), 1, "Credential task and project grants must be combined into one row");
      for (const width of [320, 390, 1280]) {
        await page.setViewportSize({ width, height: 850 });
        const size = await permissions.evaluate(element => ({ width: element.clientWidth, scrollWidth: element.scrollWidth }));
        assert.ok(size.scrollWidth <= size.width + 1, `Permission settings overflow at ${width}px`);
        await rows.getByRole("button", { name: "撤销" }).scrollIntoViewIfNeeded();
        const box = await rows.getByRole("button", { name: "撤销" }).boundingBox();
        assert.ok(box && box.x >= 0 && box.x + box.width <= width);
        if (process.env.PINORY_PERMISSION_SCREENSHOT_DIR) await page.screenshot({ path: join(process.env.PINORY_PERMISSION_SCREENSHOT_DIR, `permission-groups-${width}.png`) });
      }
      assert.equal(await permissions.getByLabel("哪些操作先问你").locator('option[value="trusted"]').innerText(), "一般操作无需确认（高级）");
      await rows.getByRole("button", { name: "撤销" }).click();
      await group.waitFor({ state: "hidden" });
      await page.getByRole("button", { name: "关闭设置", exact: true }).first().click();
      const active = (await (await api(`/api/security/grants?projectId=${ready.projectId}`)).json()).grants.filter((grant: { revokedAt?: string }) => !grant.revokedAt);
      assert.equal(active.length, 0);
    } else {
      const ids = grants.map((grant: { id: string }) => grant.id);
      const revoked = await api("/api/security/grants/revoke", { projectId: ready.projectId, ids: [...ids, credentialGrant.id] });
      assert.equal(revoked.status, 200);
      assert.deepEqual(new Set((await revoked.json()).revoked), new Set(ids));
    }
    for (const ids of [[], [42], [""], ["x".repeat(129)]]) {
      assert.equal((await api("/api/security/grants/revoke", { projectId: ready.projectId, ids })).status, 400);
    }
    assert.equal((await api("/api/security/grants/revoke", { projectId: "unknown-project", ids: [credentialGrant.id] })).status, 404);
    const afterRevoke = await create("secret", "api_auth", nextTask.id);
    assert.equal((await afterRevoke.consume()).status, 409);
    const setMode = async (approvalMode: string) => {
      assert.equal((await api("/api/project-runtime-settings", { projectId: ready.projectId, approvalMode }, false, "PATCH")).status, 200);
    };
    await setMode("trusted");
    assert.equal((await (await api(`/api/secrets/pending?projectId=${ready.projectId}`)).json()).requests.length, 1);
    assert.equal((await afterRevoke.consume()).status, 409, "Trusted ordinary operations do not authorize credentials");
    assert.equal((await api(`/api/secrets/pending/${afterRevoke.request.id}/confirm`, {projectId:ready.projectId,scope:'project'})).status, 200);
    assert.equal((await afterRevoke.consume()).status, 200);
    await manage("lock");
    const trustedLocked = await create("secret", "api_auth", nextTask.id);
    assert.equal((await trustedLocked.consume()).status, 409, "Full trust still waits for the Provider unlock dialog");
    const trustedDialogs = (await (await api(`/api/secrets/pending?projectId=${ready.projectId}`)).json()).requests;
    assert.equal(trustedDialogs.length, 1);
    assert.equal(trustedDialogs[0].kind, "unlock");
    await setMode("off");
    assert.equal((await api("/api/_secret-broker/request", { projectId: ready.projectId, pluginId: "pinory-browser", runtimeId: "test-runtime", secretRef, field: "username", action: "api_auth", taskId: nextTask.id, nonce: `off_mode_nonce_${++nonce}_123456789` }, true)).status, 403);
    assert.equal((await (await api(`/api/secrets/pending?projectId=${ready.projectId}`)).json()).requests[0].kind, "unlock", "Saved bindings may still await Provider unlock");
    await api("/api/_secret-broker/task/end", { runtimeId: "test-runtime", taskId: nextTask.id }, true);
    await setMode('manual');
    const remembered=await create('secret','api_auth',null);
    const rememberPath=`/api/secrets/pending/${remembered.request.id}`;
    assert.equal((await api(rememberPath+'/confirm',{projectId:ready.projectId,remember:true,password:'test master password'})).status,200);
    assert.equal((await remembered.consume()).status,200);
    const permissions=await(await api('/api/workspace?projectId='+ready.projectId)).json();
    assert.notEqual(permissions.sources.find((s:any)=>s.source.kind==='app'&&s.source.id==='pinory-browser').permissions.find((p:any)=>p.category==='credentials').choice,'allow');
    assert.equal((await (await create('secret','api_auth',null)).consume()).status,200,'The exact approved binding is reusable');
    await setSourceChoice('ask');
    const rejected=await create('secret','browser_type',null);
    assert.equal((await api(`/api/secrets/pending/${rejected.request.id}/deny`,{projectId:ready.projectId,remember:true})).status,200);
    assert.equal((await api('/api/_secret-broker/request',{projectId:ready.projectId,pluginId:'pinory-browser',runtimeId:'test-runtime',secretRef,action:'api_auth',nonce:`denied_mode_nonce_${++nonce}_123456789`},true)).status,403);
    await setSourceChoice('default');
    if (page) {
      const form = page.getByRole("dialog", { name: "验证本地输入" });
      for (const width of [320, 390, 1280]) {
        await page.setViewportSize({ width, height: 850 });
        await input();
        await form.waitFor({ state: "visible" });
        const field = form.getByLabel("本次密码");
        await field.fill("private-input-fixture");
        const size = await form.evaluate(element => ({ width: element.clientWidth, scrollWidth: element.scrollWidth }));
        assert.ok(size.scrollWidth <= size.width + 1, `Private input overflows at ${width}px`);
        for (const element of await form.locator("button, input").all()) {
          const box = await element.boundingBox();
          assert.ok(box && box.x >= 0 && box.x + box.width <= width);
        }
        if (process.env.PINORY_PERMISSION_SCREENSHOT_DIR) await page.screenshot({ path: join(process.env.PINORY_PERMISSION_SCREENSHOT_DIR, `private-input-${width}.png`) });
        const completed = once(child, "message");
        await form.getByRole("button", { name: "继续", exact: true }).click();
        await form.waitFor({ state: "hidden" });
        assert.equal((await completed)[0].correct, true);
      }
      await input();
      await form.waitFor({ state: "visible" });
      assert.equal(await form.getByLabel("本次密码").inputValue(), "");
      await form.getByLabel("本次密码").fill("discard-on-cancel");
      const cancelled = once(child, "message");
      await form.getByRole("button", { name: "取消", exact: true }).click();
      await form.waitFor({ state: "hidden" });
      assert.equal((await cancelled)[0].accepted, false);
      const expiring = await input(2500);
      const expired = once(child, "message");
      await form.waitFor({ state: "visible" });
      assert.equal(await form.getByLabel("本次密码").inputValue(), "");
      await form.waitFor({ state: "hidden" });
      assert.equal((await expired)[0].accepted, false);
      assert.equal((await api(`/api/interactions/pending/${expiring}/submit`, { projectId: ready.projectId, values: { secret: "late" } })).status, 410);
    }
    assert.deepEqual(pageErrors, []);
    for (const sensitive of ["test master password", "test-user", "test-private-value", "incorrect password", "private-input-fixture", "discard-on-cancel"]) assert.equal(log.includes(sensitive), false);
  } catch (error) {
    if (page && process.env.PINORY_PERMISSION_SCREENSHOT_DIR) {
      await page.screenshot({ path: join(process.env.PINORY_PERMISSION_SCREENSHOT_DIR, "permission-failure.png") });
      console.error("Permission UI failure:", pageErrors, await page.locator("body").innerText());
    }
    throw error;
  } finally {
    await browser?.close();
    if (child.exitCode === null) { child.kill(); await once(child, "exit"); }
    const { projectContainers } = await import("../core/security/sandbox/project-containers.ts");
    await projectContainers.removeProject(ready.projectPath);
    await projectContainers.removeProject(join(ready.projectPath, "other"));
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
