import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { join, resolve } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";

const prefix = "/api/auth/online/";
const authorized = (origin, state) => origin + prefix + "complete?" + new URLSearchParams({ state });

/** Tests the built host UI and account center using a dedicated database and browser contexts. */
export async function verifyPersonalOnlineLogin({ core, user, bound, other, approve, report }) {
  const accountOrigin = user.cfg.PUBLIC_URL;
  // Different sites (rather than only different ports) exercise the return cookie in a browser.
  const origin = "http://localhost:4895";
  const root = resolve(import.meta.dirname, "../..");
  const child = spawn(process.execPath, ["--experimental-strip-types", "app/server/server.ts"], {
    cwd: root, windowsHide: true,
    env: { ...process.env, PINORY_PORT: "4895", PINORY_HOST: "localhost", PI_OFFLINE: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  const append = (chunk) => { logs = (logs + chunk).slice(-8000); };
  child.stdout.on("data", append);
  child.stderr.on("data", append);
  const closed = new Promise((done) => child.once("close", done));
  try {
    let ready = false;
    for (let i = 0; i < 150; i++) {
      assert.equal(child.exitCode, null, logs);
      try { ready = (await fetch(origin + "/api/auth/status")).ok; } catch { /* wait for the isolated host */ }
      if (ready) break;
      await delay(200);
    }
    assert.ok(ready, logs);
    const start = async () => {
      const response = await fetch(origin + prefix + "start", { method: "POST", headers: { origin } });
      assert.equal(response.status, 200, response.ok ? "" : await response.text());
      return { ...await response.json(), cookie: response.headers.getSetCookie()[0].split(";")[0] };
    };
    const complete = (flow, cookie = flow.cookie) => fetch(authorized(origin, flow.state), {
      redirect: "manual", headers: { cookie },
    });
    const identity = async (cookie) => (await fetch(origin + "/api/auth/status", { headers: { cookie } })).json();

    const csrf = await fetch(origin + prefix + "start", { method: "POST", headers: { origin: accountOrigin } });
    assert.equal(csrf.status, 403);
    const flow = await start();
    const mismatched = { ...flow, state: "a".repeat(43) };
    assert.equal((await complete(mismatched)).headers.get("location"), "/?online=expired");
    assert.equal((await complete(flow, "")).headers.get("location"), "/?online=expired");
    await approve(user, flow.userCode, bound.cookie);
    const result = await complete(flow);
    assert.equal(result.headers.get("location"), "/");
    const sessionCookie = result.headers.getSetCookie().find((cookie) => cookie.startsWith("pinory_auth="));
    assert.equal((await identity(sessionCookie.split(";")[0])).user.userId, core.identity.ownerId);
    assert.equal((await complete(flow)).headers.get("location"), "/?online=expired", "a return is single use");
    const premature = await start();
    const unfinished = await complete(premature);
    assert.equal(unfinished.headers.get("location"), "/?online=failed");
    assert.ok(!unfinished.headers.getSetCookie().some((cookie) => cookie.startsWith("pinory_auth=")));

    if (report) await verifyBrowserOnlineLogin({ origin, core, user, bound, other, report });
  } finally {
    child.kill();
    await closed;
  }
}

async function verifyBrowserOnlineLogin({ origin, core, user, bound, other, report }) {
  const accountOrigin = user.cfg.PUBLIC_URL;
  const { chromium } = await import("playwright");
  const { verificationBrowserLaunchOptions } = await import("./context.mjs");
  await mkdir(report, { recursive: true });
  const viewport = { width: 1440, height: 960 };
  const browser = await chromium.launch(verificationBrowserLaunchOptions(viewport));
  try {
    for (const scenario of ["signed-in", "signed-out", "denied", "wrong-account", "expired", "device-code"]) {
      const context = await browser.newContext({ viewport, locale: "zh-CN" });
      try {
        const credentials = { email: bound.email, password: "Strong-Test-Password-121!" };
        if (scenario !== "signed-out") {
          await context.addCookies((scenario === "wrong-account" ? other : bound).cookie.split("; ").map((cookie) => {
            const split = cookie.indexOf("=");
            return { url: accountOrigin, name: cookie.slice(0, split), value: cookie.slice(split + 1) };
          }));
        }
        const page = await context.newPage();
        page.setDefaultTimeout(15000);
        const errors = [];
        page.on("pageerror", (error) => errors.push(error.message));
        if (scenario === "device-code") {
          const request = await fetch(accountOrigin + "/api/auth/device/code", {
            method: "POST", body: new URLSearchParams({ client_id: "pinory-native", scope: "openid" }),
          });
          assert.equal(request.status, 200);
          const { user_code } = await request.json();
          await page.goto(accountOrigin + "/device");
          await page.getByRole("textbox", { name: "连接码", exact: true }).fill(user_code);
          await page.getByRole("button", { name: "查看请求" }).click();
          await page.getByRole("button", { name: "拒绝", exact: true }).click();
          await page.getByRole("heading", { name: "已拒绝授权" }).waitFor();
          continue;
        }
        if (scenario === "expired") {
          await context.route(accountOrigin + "/api/auth/pinory-login", async (route) => {
            const code = new URLSearchParams(route.request().postData()).get("userCode");
            const expired = await user.pool.query(
              'UPDATE "deviceCode" SET "expiresAt" = now() - interval \'1 minute\' WHERE "userCode" = $1', [code],
            );
            assert.equal(expired.rowCount, 1);
            await route.continue();
          }, { times: 1 });
        }
        await page.goto(origin);
        const button = page.getByRole("button", { name: "使用 Pinory 在线账号登录" });
        if (scenario === "signed-in") {
          await button.waitFor();
          await page.screenshot({ path: join(report, "personal-login-entry.png") });
        }
        const handoff = page.waitForResponse(r => r.url() === accountOrigin + "/api/auth/pinory-login");
        await button.click();
        const response = await handoff;
        assert.equal(response.status(), 303, response.status() === 303 ? "" : await response.text());
        if (scenario === "signed-out") {
          await page.waitForURL((url) => url.origin === accountOrigin && url.pathname === "/sign-in");
          await page.getByLabel("邮箱").fill(credentials.email);
          await page.getByLabel("密码", { exact: true }).fill(credentials.password);
          await page.getByRole("button", { name: "登录", exact: true }).click();
        }
        await page.waitForURL((url) => url.origin === accountOrigin && url.pathname === "/device");
        assert.equal(context.pages().length, 1);
        assert.equal(new URL(page.url()).searchParams.has("user_code"), false);
        assert.equal(await page.getByText("连接码", { exact: true }).count(), 0);
        await page.getByText(origin, { exact: true }).waitFor();
        if (scenario === "wrong-account") {
          await page.getByRole("alert").getByText(/当前账号与此 Pinory 绑定的账号不同/).waitFor();
          assert.equal(await page.getByRole("button", { name: "同意授权" }).count(), 0);
          await page.getByRole("button", { name: "切换账号" }).click();
          await page.getByLabel("邮箱").fill(credentials.email);
          await page.getByLabel("密码", { exact: true }).fill(credentials.password);
          await page.getByRole("button", { name: "登录", exact: true }).click();
        }
        if (scenario === "expired") {
          await page.getByRole("alert").getByText("登录请求已过期，请返回 Pinory 重新发起。").waitFor();
          assert.equal(await page.getByRole("button", { name: "同意授权" }).count(), 0);
          await page.getByRole("link", { name: "返回 Pinory" }).click();
        } else if (scenario === "denied") {
          await page.getByRole("button", { name: "拒绝", exact: true }).click();
        } else {
          const authorize = page.getByRole("button", { name: "同意授权" });
          await authorize.waitFor();
          if (scenario === "signed-in") {
            await page.screenshot({ path: join(report, "personal-authorization-desktop.png") });
            await page.setViewportSize({ width: 360, height: 780 });
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
            await page.screenshot({ path: join(report, "personal-authorization-mobile.png") });
          }
          await authorize.click();
        }
        await page.waitForURL((url) => url.origin === origin && url.pathname === "/");
        assert.equal(context.pages().length, 1);
        const status = await (await context.request.get(origin + "/api/auth/status")).json();
        if (scenario === "denied" || scenario === "expired") {
          assert.equal(status.authenticated, false);
          await page.getByRole("alert").getByText(scenario === "denied"
            ? "已取消在线账号登录。"
            : "登录请求已过期，请重新发起。").waitFor();
        } else {
          assert.equal(status.user?.userId, core.identity.ownerId, JSON.stringify(status));
          core.identity.revoke(status.session.id);
        }
        assert.deepEqual(errors, []);
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }
}

/** Exercise the production entry and callback without replacing Vite's proxy rules. */
export async function verifyManagedLogin({ user, admin, baseUrl, projectId, assign }) {
  const origin = new URL(baseUrl);
  const backendPort = "4895";
  const fixtureKey = "managed-test-only-api-key";
  let fixtureCalls = 0;
  const upstream = createServer((request, response) => {
    request.resume();
    request.once("end", () => {
      const accepted = request.url === "/v1/chat/completions" && request.headers.authorization === "Bearer " + fixtureKey;
      response.writeHead(accepted ? 200 : 401, { "content-type": accepted ? "text/event-stream" : "application/json" });
      if (!accepted) { response.end('{"error":{"message":"unexpected credential or endpoint"}}'); return; }
      fixtureCalls++;
      const chunk = { id: "managed-proof", object: "chat.completion.chunk", created: 1, model: "fixture-chat" };
      response.end('data: ' + JSON.stringify({ ...chunk, choices: [{ index: 0, delta: { content: "ok" }, finish_reason: null }] })
        + '\n\ndata: ' + JSON.stringify({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }) + '\n\ndata: [DONE]\n\n');
    });
  }).listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const upstreamBase = "http://127.0.0.1:" + upstream.address().port + "/v1";
  await mkdir(join(process.env.PINORY_HOME, ".pi"), { recursive: true });
  await writeFile(join(process.env.PINORY_HOME, ".pi", "models.json"), JSON.stringify({ providers: {
    "managed-fixture": { name: "宿主测试供应商", api: "openai-completions", baseUrl: upstreamBase,
      apiKey: fixtureKey, models: [{ id: "fixture-chat" }] },
  } }));
  const child = spawn(process.execPath, ["--experimental-strip-types", "app/server/server.ts"], {
    cwd: resolve(import.meta.dirname, "../.."), windowsHide: true,
    env: { ...process.env, PINORY_PORT: backendPort, PINORY_HOST: "127.0.0.1", PI_OFFLINE: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "", vite, browser;
  const append = (chunk) => { logs = (logs + chunk).slice(-8000); };
  child.stdout.on("data", append);
  child.stderr.on("data", append);
  const closed = new Promise((done) => child.once("close", done));
  const originalPort = process.env.PINORY_PORT;
  try {
    let ready = false;
    for (let i = 0; i < 100 && child.exitCode === null; i++) {
      try { ready = (await fetch(`http://127.0.0.1:${backendPort}/api/auth/status`)).ok; } catch { /* wait for host */ }
      if (ready) break;
      await delay(200);
    }
    assert.ok(ready, logs);
    const { build, preview } = await import("vite");
    process.env.PINORY_PORT = backendPort;
    const config = {
      logLevel: "warn",
      cacheDir: join(process.env.PINORY_HOME, "vite-cache"),
      build: { outDir: join(process.env.PINORY_HOME, "workspace-test-dist") },
    };
    await build(config);
    vite = await preview({ ...config, preview: { host: origin.hostname, port: Number(origin.port), strictPort: true } });

    const backendStatus = await (await fetch(new URL("/api/auth/status", origin))).json();
    assert.equal(backendStatus.externalLogin?.systemsUrl, user.cfg.PUBLIC_URL + "/?page=systems");
    const expired = await fetch(new URL("/platform/callback", origin), { redirect: "manual" });
    assert.equal(expired.status, 303, "Vite must proxy the callback rather than serving the host HTML");
    assert.equal(expired.headers.get("location"), "/?managed=expired");
    const initialRedirect = await fetch(backendStatus.externalLogin.url, { redirect: "manual" });
    assert.equal(initialRedirect.status, 302, "managed login start: " + initialRedirect.headers.get("location") + "\n" + logs);
    const { chromium } = await import("playwright");
    const { verificationBrowserLaunchOptions } = await import("./context.mjs");
    const viewport = { width: 1200, height: 800 };
    browser = await chromium.launch(verificationBrowserLaunchOptions(viewport));
    const context = await browser.newContext({ viewport, locale: "zh-CN" });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    let attempts = 0;
    const navigation = [];
    page.on("request", request => {
      if (!request.isNavigationRequest()) return;
      const url = new URL(request.url());
      if (url.pathname === "/platform/login") attempts++;
      navigation.push(url.origin + url.pathname + (url.searchParams.has("error") ? " [" + url.searchParams.get("error") + "]" : ""));
    });
    await page.goto(origin.href, { waitUntil: "commit" });
    await page.waitForURL(url => url.origin === user.cfg.PUBLIC_URL && url.pathname === "/sign-in"
      || url.origin === origin.origin && url.searchParams.get("managed") === "failed",
    { timeout: 120_000, waitUntil: "domcontentloaded" });
    assert.equal(new URL(page.url()).origin, user.cfg.PUBLIC_URL, navigation.join("\n") + "\n" + logs);
    await page.getByLabel("邮箱").fill(admin.email);
    await page.getByLabel("密码", { exact: true }).fill("Strong-Test-Password-121!");
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await page.getByRole("button", { name: "允许访问" }).click();
    await page.getByRole("alert").filter({ hasText: /还没有分配到这台 Pinory/ }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get("managed"), "not-assigned");
    assert.equal((await (await context.request.get(new URL("/api/auth/status", origin).href)).json()).authenticated, false);
    assert.equal(await page.getByRole("link", { name: "查看我的系统" }).getAttribute("href"), user.cfg.PUBLIC_URL + "/?page=systems");
    assert.equal(await page.getByLabel("密码", { exact: true }).count(), 0);
    await page.reload();
    await page.getByRole("alert").filter({ hasText: /还没有分配到这台 Pinory/ }).waitFor();
    assert.equal(attempts, 1, "an error or refresh must not start another login");

    await assign("owner");
    try {
      await page.getByRole("link", { name: "重新登录" }).click();
      await page.waitForURL(url => url.pathname === "/consent" || url.searchParams.get("projectId") === projectId);
      if (new URL(page.url()).pathname === "/consent")
        await page.getByRole("button", { name: "允许访问" }).click();
      await page.waitForURL(url => url.origin === origin.origin && url.searchParams.get("projectId") === projectId);
      const status = await (await context.request.get(new URL("/api/auth/status", origin).href)).json();
      assert.equal(status.authenticated, true);
      assert.equal(status.user.provider, "oidc");
      assert.equal(status.user.username, admin.name);
      const language = await context.request.put(new URL("/api/interface-preference", origin).href, {
        headers: { origin: origin.origin }, data: { scope: "global", preference: "zh-CN" },
      });
      assert.equal(language.status(), 200, await language.text());
      await page.evaluate(() => window.dispatchEvent(new StorageEvent("storage", { key: "pinory.interface-language-updated" })));
      await page.locator('html[lang="zh-CN"]').waitFor();
      await page.locator(".sidebar-footer").getByRole("button", { name: "设置", exact: true }).click();
      await page.getByRole("navigation", { name: "设置分类" }).getByRole("button", { name: "账户", exact: true }).click();
      await page.getByRole("region", { name: "账户信息" }).getByText(admin.name, { exact: true }).waitFor();
      const accountSystem = page.getByRole("region", { name: "账号系统", exact: true });
      assert.equal(await accountSystem.count(), 0);
      const identityCard = page.getByRole("region", { name: "账户信息", exact: true });
      const accountUrl = new URL(await identityCard.getByRole("link", { name: "账号后台" }).getAttribute("href"));
      assert.equal(accountUrl.origin, user.cfg.PUBLIC_URL);
      assert.equal(accountUrl.searchParams.get("page"), "systems");
      assert.equal(await identityCard.getByRole("button", { name: /解除绑定|绑定 Pinory 账号/ }).count(), 0);
      const connection = await context.request.get(new URL("/api/platform/connection?projectId=" + encodeURIComponent(projectId), origin).href);
      assert.equal(connection.status(), 403);
      await page.setViewportSize({ width: 390, height: 844 });
      assert.ok(await identityCard.evaluate(el => el.scrollWidth <= el.clientWidth), "managed account card fits mobile width");
      await page.setViewportSize(viewport);
      assert.equal(attempts, 2);
      await page.goto(new URL("/?projectId=" + encodeURIComponent(projectId), origin).href);
      await page.getByRole("button", { name: "全部", exact: true }).click();
      await page.getByRole("button", { name: "打开 扩展商城", exact: true }).click();
      const market = page.frameLocator('iframe[title="扩展商城"]');
      await market.getByRole("button", { name: "我的发布", exact: true }).waitFor({ timeout: 30000 });
      assert.equal(await market.getByText(/disturbed or locked|无法读取商城来源/).count(), 0);
      const config = await (await context.request.get(new URL("/api/models-config?projectId=" + encodeURIComponent(projectId), origin).href)).json();
      assert.equal(config.providers.find(provider => provider.name === "managed-fixture").apiKey, "");
      const probeUrl = new URL("/api/models-config/test", origin).href;
      const probe = await context.request.post(probeUrl, { headers: { origin: origin.origin }, data: {
        saved: true, projectId, provider: "managed-fixture", modelId: "fixture-chat", baseUrl: upstreamBase + "/untrusted",
      } });
      assert.equal((await probe.json()).ok, true);
      assert.equal(fixtureCalls, 1);
      const draft = await context.request.post(probeUrl, { headers: { origin: origin.origin }, data: {
        projectId, provider: "managed-fixture", modelId: "fixture-chat", baseUrl: upstreamBase, api: "openai-completions",
      } });
      assert.equal(draft.status(), 400);
      assert.equal(fixtureCalls, 1, "an unsaved connection cannot use the hidden host key");
      await page.goto(origin.href);
      await page.locator(".sidebar-footer").getByRole("button", { name: "设置", exact: true }).click();
      await page.getByRole("navigation", { name: "设置分类" }).getByRole("button", { name: "账户", exact: true }).click();
      await page.getByRole("button", { name: "退出登录", exact: true }).click();
      const expectSignInForm = async tab => {
        await tab.waitForURL(url => url.origin === user.cfg.PUBLIC_URL && url.pathname === "/sign-in");
        await tab.getByLabel("密码", { exact: true }).waitFor();
      };
      await expectSignInForm(page);
      assert.equal((await context.request.get(new URL("/api/bootstrap", origin).href)).status(), 401);
      await page.reload();
      await expectSignInForm(page);
      assert.equal(attempts, 3, "sign-out opens the sign-in form once; refreshing it does not restart host login");
      const secondTab = await context.newPage();
      await secondTab.goto(origin.href);
      await expectSignInForm(secondTab);
      assert.equal((await context.request.get(new URL("/api/bootstrap", origin).href)).status(), 401);
      await secondTab.getByLabel("邮箱").fill(admin.email);
      await secondTab.getByLabel("密码", { exact: true }).fill("Strong-Test-Password-121!");
      await secondTab.getByRole("button", { name: "登录", exact: true }).click();
      await secondTab.waitForURL(url => url.pathname === "/consent" || url.searchParams.get("projectId") === projectId);
      if (new URL(secondTab.url()).pathname === "/consent") await secondTab.getByRole("button", { name: "允许访问" }).click();
      await secondTab.waitForURL(url => url.origin === origin.origin && url.searchParams.get("projectId") === projectId);
      const next = await (await context.request.get(new URL("/api/auth/status", origin).href)).json();
      assert.equal(next.authenticated, true);
      assert.notEqual(next.session.id, status.session.id);
      assert.ok(!(await context.cookies(origin.href)).some(cookie => cookie.name === "pinory_signed_out"));
    } finally {
      await assign(null);
    }
  } finally {
    await new Promise(done => upstream.close(done));
    try {
      await browser?.close();
      if (vite) await new Promise(done => vite.httpServer.close(done));
    } finally {
      if (originalPort === undefined) delete process.env.PINORY_PORT;
      else process.env.PINORY_PORT = originalPort;
      child.kill();
      await closed;
    }
  }
}

export async function verifyOpeningAdministration({ origin, report }) {
  const { chromium } = await import("playwright");
  const { verificationBrowserLaunchOptions } = await import("./context.mjs");
  const { mkdir } = await import("node:fs/promises");
  const { join } = await import("node:path");
  await mkdir(report, { recursive: true });
  const browser = await chromium.launch(
    verificationBrowserLaunchOptions({ width: 1440, height: 960 }),
  );
  try {
    const page = await browser.newPage({ locale: "zh-CN",
        viewport: { width: 1440, height: 960 },
      }),
      errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    const response = await page.request.post(
      origin + "/api/auth/sign-in/email",
      {
        headers: { origin },
        data: {
          email: "admin@acceptance.test",
          password: "Strong-Test-Password-121!",
        },
      },
    );
    assert.equal(response.status(), 200, await response.text());
    await page.goto(origin + "/?page=integrations");
    await page.getByRole("tab", { name: "Pinory 主机", exact: true }).click();
    await page.getByRole("button", { name: "系统开通", exact: true }).click();
    await page.locator("summary").filter({ hasText: /^系统开通规则/ }).press("Enter");
    await page.locator('details[open] select[name="mode"]').waitFor();
    await page.screenshot({ path: join(report, "opening-admin-desktop.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    await delay(200);
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      "opening admin mobile width",
    );
    await page.screenshot({ path: join(report, "opening-admin-mobile.png") });
    await page.getByRole("tab", { name: "主机设置", exact: true }).click();
    await page.getByLabel("最多承载系统数", { exact: true }).waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
