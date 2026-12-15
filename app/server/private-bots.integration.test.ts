import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { provisionProjects } from "../../tests/fixtures/control-plane.ts";
import { openControlPlane } from "../core/control-plane/index.ts";
import { PlatformCredentials } from "../core/platform/credentials.ts";
import { botLocalVaultExtension } from "../shared/bots.ts";

async function verifyPrivateBot(t: TestContext, managed: boolean) {
  const root = mkdtempSync(join(tmpdir(), "pinory-bot-preview-")), home = join(root, "home"), project = join(root, "project");
  const hostState = join(home, ".pi", "pinory"), database = join(hostState, "control.sqlite");
  const prompts: Array<Record<string, unknown>> = [];
  const held = new Map<string, () => void>();
  let concurrency: number | undefined;
  let origin: string, issuer: string, assignmentChecks = 0;
  const provider = createServer(async (req, res) => {
    if (req.url === "/api/v1/systems/access") {
      assignmentChecks++;
      const assigned = ["Bearer author", "Bearer colleague"].includes(req.headers.authorization ?? "");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ origin, mode:"workspace", validUntil:null, brandId:null, brandRevision:null,
        revision:null, apps:[], projects:assigned ? [{ id:"bot-fixture",role:"member" }] : [] }));
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.url === "/api/v1/integrations/hosts/fixture-host/control") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ release: false, job: null, botHostingEnabled: false, ...(concurrency && {
        botHostStorage: { retentionDays: 6, totalMiB: 96, fileStorageMiB: 128, maxConcurrentRuns: concurrency },
      }) }));
      return;
    }
    if (req.url !== "/v1/chat/completions") { res.writeHead(404).end(); return; }
    prompts.push(JSON.parse(Buffer.concat(chunks).toString()));
    const request = prompts.at(-1)!;
    const hold = /\bslot-fixture-[AB]\b/.exec(JSON.stringify(request))?.[0];
    if (hold) await new Promise<void>(resolve => held.set(hold, resolve));
    const envelope = { id: "private-fixture", object: "chat.completion.chunk", created: 1, model: "fixture" };
    const followup = (request.messages as Array<{ role: string }>).some(message => message.role === "tool");
    const credentialFixture = JSON.stringify(request.messages).includes("credential-policy-fixture");
    const tool = (request.tools as Array<{ function: { name: string } }> | undefined)
      ?.find(({ function: { name } }) => name === (credentialFixture ? "run_credential_action" : "fixture_convert"))?.function.name;
    const callTool = tool && !followup;
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end([{ ...envelope, choices: [{ index: 0, delta: callTool
      ? { role: "assistant", tool_calls: [{ index: 0, id: "call_fixture", type: "function", function: { name: tool,
        arguments: credentialFixture ? '{"name":"not-approved"}' : '{}' } }] }
      : { role: "assistant", content: "测试结果" }, finish_reason: null }] },
      { ...envelope, choices: [{ index: 0, delta: {}, finish_reason: callTool ? "tool_calls" : "stop" }],
        usage: { prompt_tokens: 22, completion_tokens: 5, total_tokens: 27 } }]
      .map(value => "data: " + JSON.stringify(value) + "\n\n").join("") + "data: [DONE]\n\n");
  });
  provider.listen(0, "127.0.0.1"); await once(provider, "listening");
  const portReservation = createServer().listen(0, "127.0.0.1");
  await once(portReservation, "listening");
  const port = (portReservation.address() as { port: number }).port;
  portReservation.close(); await once(portReservation, "close");
  origin = "http://127.0.0.1:" + port;
  const fixtureUrl = `http://127.0.0.1:${(provider.address() as { port: number }).port}`;
  const modelUrl = `${fixtureUrl}/v1`;
  issuer = `${fixtureUrl}/api/auth`;
  mkdirSync(join(project, ".pi"), { recursive: true });
  mkdirSync(join(project, "bot-rules"), { recursive: true });
  provisionProjects(home, [{ id: "bot-fixture", path: project, name: "Test", summary: "",
    executionMode: managed ? "project-isolated" : "host-unrestricted" }]);
  writeFileSync(join(project, "AGENTS.md"), "DO_NOT_COPY_PRIVATE_PROJECT_RULES");
  writeFileSync(join(project, "bot-rules", "rules.json"), '{"length":3}');
  writeFileSync(join(project, ".pi", "models.json"), JSON.stringify({ providers: {
    fixture: { baseUrl: modelUrl, api: "openai-completions", apiKey: "fixture-key",
      models: [{ id: "fixture", name: "Fixture", input: ["text", "image"], contextWindow: 20000, maxTokens: 2048 }] },
  } }));
  const managedCookies = managed ? (() => {
    // Skip the browser login while supplying the credentials used for normal session revalidation.
    const plane = openControlPlane(database);
    try {
      const vault = new PlatformCredentials(plane.database, hostState);
      const key = { ...generateKeyPairSync("ed25519").privateKey.export({ format: "jwk" }), kid: "fixture-key" };
      plane.database.sql.prepare("INSERT INTO platform_host_connection VALUES ('host',?,?)")
        .run(JSON.stringify({ baseUrl: origin, issuer, name: "Fixture accounts", clientId: "fixture-client",
          resource: `${fixtureUrl}/api/v1`, hostId: "fixture-host" }), vault.encrypt(JSON.stringify(key), "host"));
      const cookie = (userId: string, projectIds: string[]) => {
        const accountId = `fixture-${userId}`;
        vault.save(accountId, issuer, { id: accountId, username: userId, subject: userId, issuer, ownerId: userId },
          { access: userId, expiresAt: Date.now() + 600_000 });
        return `pinory_auth=${plane.identity.createExternalSession({ userId, username: userId, subject: userId, issuer, projectIds,access:{} },
          id => vault.encrypt(JSON.stringify({ accountId }), id)).token}`;
      };
      return { author: cookie("author", ["bot-fixture"]), colleague: cookie("colleague", ["bot-fixture"]), outsider: cookie("outsider", []) };
    } finally { plane.database.close(); }
  })() : undefined;
  let child: ReturnType<typeof spawn> | undefined;
  let log = "";
  const stop = async () => { if (child?.exitCode === null && child.signalCode === null) { child.kill(); await once(child, "exit"); } };
  t.after(async () => {
    if (child?.exitCode && log) t.diagnostic(`Server exited with ${child.exitCode}\n${log.slice(-6000)}`);
    for (const release of held.values()) release();
    await stop(); provider.closeAllConnections(); provider.close(); await once(provider, "close");
    if (process.env.PINORY_TEST_SUPERVISOR_IMAGE) {
      const { resolveContainerEngineAsync } = await import("../core/security/sandbox/container-engine.ts");
      const { projectContainers } = await import("../core/security/sandbox/project-containers.ts");
      const { botContainerRoot } = await import("../core/security/sandbox/task-workspace.ts");
      const engine = await resolveContainerEngineAsync();
      if (engine) await projectContainers.removeProject(botContainerRoot(project, hostState), engine);
      await projectContainers.close();
    }
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const start = async () => {
    child = spawn(process.execPath, [resolve("app/server/server.ts")], { windowsHide: true,
      env: { ...process.env, PINORY_HOME: home, PINORY_RUNTIME_HOME: join(root, "runtime"),
        PINORY_CACHE_DIR: join(root, "cache"), PINORY_HOST: "127.0.0.1", PINORY_PORT: String(port),
        PINORY_BOT_CONTEXT_DAYS: managed ? "6" : "",
        PINORY_BOTS_PREVIEW: "", PINORY_BOTS_HOSTING: managed ? "1" : "", PINORY_DEPLOYMENT_KIND: managed ? "enterprise" : "",
        PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1" } });
    child.stdout?.on("data", chunk => { log += chunk; }); child.stderr?.on("data", chunk => { log += chunk; });
    for (let i = 0; i < 200; i++) {
      try { if ((await fetch(origin + "/api/auth/status")).ok) return; } catch { /* Startup. */ }
      if (child.exitCode !== null) break;
      await delay(100);
    }
    assert.fail(log);
  };
  await start();
  const api = async (pathname: string, method = "GET", data?: unknown, cookie = "") => {
    const response = await fetch(origin + pathname, {
      method, headers: { cookie, "content-type": "application/json" },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    });
    return { response, body: await response.json() as any };
  };
  const projectQuery = "?projectId=bot-fixture";
  assert.equal((await api("/api/bots" + projectQuery)).response.status, 401);
  let cookie = managedCookies?.author;
  if (!cookie) {
    const setup = await api("/api/auth/setup", "POST", { username: "test-owner", password: "test owner password" });
    assert.equal(setup.response.status, 200, JSON.stringify(setup.body));
    cookie = setup.response.headers.get("set-cookie")!.split(";")[0];
  }
  const policy = (await api("/api/agents" + projectQuery, "GET", undefined, cookie)).body.shellPolicy;
  assert.equal(policy.deploymentKind, managed ? "enterprise" : "personal-local");
  assert.equal(policy.privateBots, true);
  assert.equal(policy.hostedBots, undefined);
  const storage = "/api/bots/host-storage";
  assert.equal((await api(storage)).response.status, 401);
  const defaultStorage = await api(storage, "GET", undefined, cookie);
  if (managed) {
    assert.equal(defaultStorage.response.status, 403);
    assert.equal((await api(storage, "PUT", { retentionDays: 1, totalMiB: 8 }, cookie)).response.status, 403);
  } else {
    assert.equal(defaultStorage.response.status, 200, JSON.stringify(defaultStorage.body));
    assert.deepEqual(defaultStorage.body, { retentionDays: 7, totalMiB: 512 });
    assert.equal((await api(storage, "PUT", { retentionDays: 0, totalMiB: 10 }, cookie)).response.status, 400);
    assert.deepEqual((await api(storage, "PUT", { retentionDays: 4, totalMiB: 64 }, cookie)).body, { retentionDays: 4, totalMiB: 64 });
  }
  const res = await api("/api/agents" + projectQuery, "POST", { name: "Bot Agent", description: "Test agent duties" }, cookie);
  const agent = res.body.agent;
  assert.ok(agent?.id, JSON.stringify(res.body));
  const edit = (extensionIds: string[]) => api(`/api/agents/${agent.id}${projectQuery}`, "PATCH", {
    instructions: "This instruction belongs to the author Agent.", model: { mode: "select", provider: "fixture", modelId: "fixture" },
    extensions: { mode: "select", extensionIds },
  }, cookie);
  assert.equal((await edit(["app:unsupported"])).response.status, 200);
  const created = await api("/api/bots" + projectQuery, "POST", { agentId: agent.id, contextBudget: 4096 }, cookie);
  assert.equal(created.response.status, managed ? 201 : 403, JSON.stringify(created.body));
  const { user } = (await api("/api/auth/status", "GET", undefined, cookie)).body;
  assert.ok(user?.userId);
  const { BotRepository } = await import("../core/bots/repository.ts");
  if (!managed) {
    const seeded = openControlPlane(database);
    try {
      // Simulate a Bot already present at upgrade; the new rule only affects creation.
      new BotRepository(seeded.database).create("bot-fixture", agent.id, user.userId, agent.name, agent.description, true, { contextBudget: 4096 });
    } finally { seeded.database.close(); }
  }
  const bot = (await api("/api/bots" + projectQuery, "GET", undefined, cookie)).body.bots.find((bot: any) => bot.agentId === agent.id);
  assert.equal(bot?.contextBudget, 4096);
  const botId = bot.id, runs = `/api/bots/${botId}/runs${projectQuery}`;
  const profile = `/api/bots/${botId}/profile${projectQuery}`;
  const dataAccessPath = `/api/bots/${botId}/data-access${projectQuery}`;
  const initialPolicy = { directories: [], extensionData: [] };
  const dataAccess = await api(dataAccessPath, "GET", undefined, cookie);
  assert.equal(dataAccess.response.status, 200, JSON.stringify(dataAccess.body));
  assert.deepEqual(dataAccess.body.policy, initialPolicy);
  const authorPolicy = { directories: ["bot-rules"], extensionData: [] };
  const savedPolicy = await api(dataAccessPath, "PUT", authorPolicy, cookie);
  assert.equal(savedPolicy.response.status, 200, JSON.stringify(savedPolicy.body));
  assert.deepEqual(savedPolicy.body, { policy: authorPolicy });
  assert.deepEqual((await api(dataAccessPath, "GET", undefined, cookie)).body.policy, authorPolicy);
  assert.deepEqual((await api(dataAccessPath, "PUT", initialPolicy, cookie)).body, { policy: initialPolicy });
  const changed = await api(profile, "PATCH", { description: "Only this Bot has this duty", retainedMiB: 32, retainHistory: false }, cookie);
  assert.equal(changed.response.status, 200);
  assert.equal(changed.body.bot.contextBudget, 4096);
  assert.equal(changed.body.bot.description, "Only this Bot has this duty");
  assert.equal(changed.body.bot.retainedMiB, 32);
  assert.equal(changed.body.bot.retainHistory, false);
  if (managedCookies) {
    assert.deepEqual((await api("/api/bots" + projectQuery, "GET", undefined, managedCookies.colleague)).body.bots, []);
    assert.equal((await api(runs, "GET", undefined, managedCookies.colleague)).response.status, 404);
    assert.equal((await api(profile, "PATCH", { retainHistory: true }, managedCookies.colleague)).response.status, 404);
    assert.equal((await api(dataAccessPath, "PUT", authorPolicy, managedCookies.colleague)).response.status, 404);
    assert.equal((await api("/api/bots" + projectQuery, "POST", { agentId: agent.id }, managedCookies.outsider)).response.status, 404);
  }
  // The rest of the scenario checks history replay after restart.
  const historyEnabled = await api(profile, "PATCH", { retainHistory: true }, cookie);
  assert.equal(historyEnabled.body.bot.retainHistory, true);
  assert.equal((await api(`/api/bots/${botId}/configuration${projectQuery}`, "POST", {}, cookie)).response.ok, false);
  const submit = { requestId: randomUUID(), conversationId: randomUUID(), text: "Only the explicitly provided input" };
  const unsupported = await api(runs, "POST", submit, cookie);
  assert.equal(unsupported.response.status, 400);
  assert.match(unsupported.body.error, /app:unsupported/);
  assert.equal(prompts.length, 0, "do not silently run a different configuration");
  assert.equal((await edit([])).response.status, 200);
  const queued = await api(runs, "POST", submit, cookie);
  assert.equal(queued.response.status, 202, JSON.stringify(queued.body));
  const completed = async (id: string, attempts = 400) => {
    let record;
    for (let i = 0; i < attempts; i++) {
      record = (await api(runs, "GET", undefined, cookie)).body.runs?.find((run: { id: string }) => run.id === id);
      if (record?.status === "completed" || record?.status === "failed") break;
      await delay(100);
    }
    assert.equal(record?.status, "completed", JSON.stringify(record) + log);
    return record;
  };
  const record = await completed(queued.body.run.id);
  assert.equal(record.text, "测试结果");
  assert.equal(record.message, submit.text);
  assert.equal(record.conversationId, submit.conversationId);
  assert.ok(record.finishedAt >= record.createdAt);
  assert.equal(prompts.length, 1);
  assert.ok(!(prompts[0].tools as Array<{ function: { name: string } }> | undefined)
    ?.some(({ function: { name } }) => name === "fixture_convert"), "the normal Bot chat does not expose unselected extensions");
  assert.match(JSON.stringify(prompts[0]), /This instruction belongs to the author Agent/);
  assert.match(JSON.stringify(prompts[0]), /Only the explicitly provided input/);
  assert.match(JSON.stringify(prompts[0]), /Only this Bot has this duty/);
  assert.doesNotMatch(JSON.stringify(prompts[0]), /Test agent duties/);
  assert.doesNotMatch(JSON.stringify(prompts[0]), /DO_NOT_COPY_PRIVATE_PROJECT_RULES/);
  await stop();
  const previousAssignmentChecks = assignmentChecks;
  if (managed) {
    const plane = openControlPlane(database);
    try {
      plane.database.sql.prepare("UPDATE external_sessions SET checked_at=0 WHERE json_extract(identity,'$.userId')='author'").run();
    } finally { plane.database.close(); }
  }
  await start();
  const retried = await api(runs, "POST", submit, cookie);
  assert.equal(retried.body.run?.id, queued.body.run.id);
  assert.equal((await api(runs, "GET", undefined, cookie)).body.runs[0].text, "测试结果");
  assert.equal(prompts.length, 1, "a restarted host must not replay a completed request");
  if (managed) assert.ok(assignmentChecks > previousAssignmentChecks, "account assignments are rechecked after restart");

  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+XnEcAAAAASUVORK5CYII=", "base64");
  const uploaded = await fetch(origin + "/api/attachments?operation=upload&projectId=bot-fixture&name=sample.png",
    { method: "POST", headers: { cookie, "content-type": "image/png" }, body: png });
  assert.equal(uploaded.status, 200, await uploaded.clone().text());
  const { relativePath } = await uploaded.json() as { relativePath: string };
  assert.equal(relativePath, "Attachments/sample.png");
  assert.deepEqual(readFileSync(join(project, relativePath)), png);
  const top = "Quarter & Year", folder = `${top}/报表`, filename = "中文 #1.csv", filePath = join(project, folder, filename);
  mkdirSync(join(project, folder), { recursive: true });
  writeFileSync(filePath, "draft before selection");
  const command = { requestId: randomUUID(), conversationId: submit.conversationId, text: "See these files" };
  const withReference = (path: string) => ({ ...command, text: `See these files\r\n@${path}` });
  for (const denied of [".pi/models.json", "../outside.txt", "./../outside.txt"])
    assert.equal((await api(runs, "POST", withReference(denied), cookie)).response.status, 403);
  assert.equal((await api(runs, "POST", withReference(folder), cookie)).response.status, 400);
  assert.equal((await api(runs, "POST", withReference("missing.txt"), cookie)).response.status, 404);
  if (managedCookies)
    assert.equal((await api(runs, "POST", withReference(`${folder}/${filename}`), managedCookies.outsider)).response.status, 404);
  writeFileSync(filePath, "explicitly selected CSV");
  const { response: reply, body: followupBody } = await api(runs, "POST", {
    ...withReference(`./${folder}/${filename}`), projectFiles: [relativePath],
  }, cookie);
  assert.equal(reply.status, 202, JSON.stringify(followupBody));
  assert.deepEqual((await completed(followupBody.run.id)).attachments, ["sample.png", filename]);
  const messages = (index: number) => prompts[index]!.messages as Array<{ role: string; content: unknown }>;
  assert.deepEqual(messages(1).slice(0, messages(0).length), messages(0), "adding images and files leaves the earlier model input intact");
  const followupPrompt = JSON.stringify(prompts[1]);
  assert.match(followupPrompt, /Only the explicitly provided input/);
  assert.match(followupPrompt, /测试结果/);
  assert.match(followupPrompt, /explicitly selected CSV/);
  assert.doesNotMatch(followupPrompt, /Quarter & Year|draft before selection/);
  assert.equal(readFileSync(filePath, "utf8"), "explicitly selected CSV");
  assert.match(followupPrompt, /data:image\/png;base64/);
  const separate = await api(runs, "POST", { requestId: randomUUID(), conversationId: randomUUID(), text: "Start over" }, cookie);
  assert.equal(separate.response.status, 202, JSON.stringify(separate.body));
  await completed(separate.body.run.id);
  await stop(); await start();
  const continued = await api(runs, "POST", { ...submit, requestId: randomUUID(), text: "Continue from your last answer" }, cookie);
  assert.equal(continued.response.status, 202, JSON.stringify(continued.body));
  await completed(continued.body.run.id);
  assert.deepEqual(messages(3).slice(0, messages(1).length), messages(1),
    "switching back after restart preserves the attachment content and its original prefix");
  assert.match(JSON.stringify(prompts[3]), /explicitly selected CSV/);
  assert.equal(messages(3).flatMap(({ content }) => Array.isArray(content) ? content : [])
    .filter(block => block.type === "image_url").length, 1);
  assert.doesNotMatch(JSON.stringify(prompts[3]), /Quarter & Year|Start over/);
  const sidebar = await api(runs + "&view=conversations", "GET", undefined, cookie);
  assert.equal(sidebar.response.status, 200, JSON.stringify(sidebar.body));
  assert.deepEqual(sidebar.body.sessions.map((item: { title: string }) => item.title), [submit.text, "Start over"]);
  const firstConversation = await api(runs + "&conversationId=" + submit.conversationId, "GET", undefined, cookie);
  assert.deepEqual(firstConversation.body.runs.map((run: { id: string }) => run.id), [queued.body.run.id, followupBody.run.id, continued.body.run.id]);
  assert.doesNotMatch(JSON.stringify(prompts[2]), /Only the explicitly provided input|explicitly selected CSV|image_url/);
  const chatPath = (id: string) => `/api/bots/${botId}/conversations/${id}${projectQuery}`;
  assert.equal((await api(chatPath(submit.conversationId), "DELETE", undefined, cookie)).response.status, 200);
  assert.deepEqual((await api(runs + "&conversationId=" + submit.conversationId, "GET", undefined, cookie)).body.runs, []);
  const remaining = await api(runs + "&view=conversations", "GET", undefined, cookie);
  assert.deepEqual(remaining.body.sessions.map((item: { title: string }) => item.title), ["Start over"]);
  assert.equal((await api(runs, "POST", { ...submit, requestId: randomUUID() }, cookie)).response.ok, false);
  assert.equal((await api(runs, "POST", submit, cookie)).response.ok, false);
  assert.equal(prompts.length, 4);

  if (managed) {
    const command = (text: string, conversationId = randomUUID()) => ({ requestId: randomUUID(), conversationId, text });
    const a = command("slot-fixture-A"), b = command("slot-fixture-B");
    const first = await api(runs, "POST", a, cookie);
    const second = await api(runs, "POST", b, cookie);
    assert.equal(first.response.status, 202, JSON.stringify(first.body));
    assert.equal(second.response.status, 202, JSON.stringify(second.body));
    const waitHeld = async (name: string, timeout: number) => {
      const until = Date.now() + timeout;
      while (!held.has(name) && Date.now() < until) await delay(100);
      assert.ok(held.has(name), `Model did not receive ${name}: ${log}`);
    };
    await waitHeld(a.text, 25_000);
    const waiting = await api(runs, "GET", undefined, cookie);
    assert.equal(waiting.body.runs.find((run: { id: string }) => run.id === second.body.run.id).status, "queued");
    const duplicateTurn = await api(runs, "POST", command("another turn", a.conversationId), cookie);
    assert.match(duplicateTurn.body.error, /正在回复/);
    assert.equal(held.size, 1);
    const burst = await Promise.all(Array.from({ length: 8 }, (_, n) => api(runs, "POST", command(`queue-burst-${n}`), cookie)));
    for (const { response, body } of burst) {
      assert.equal(response.status, 202, JSON.stringify(body));
      assert.equal(body.run.status, "queued");
      const path = `/api/bots/${botId}/runs/${body.run.id}${projectQuery}`;
      assert.equal((await api(path, "DELETE", undefined, cookie)).response.status, 200);
      assert.equal((await api(path, "GET", undefined, cookie)).body.run.status, "cancelled");
    }
    concurrency = 2;
    await waitHeld(b.text, 28_000); // Also verifies the next signed host sync, without a restart.
    assert.equal(held.size, 2, "independent conversations reach the model concurrently");
    for (const release of held.values()) release();
    assert.equal((await completed(first.body.run.id)).conversationId, a.conversationId);
    assert.equal((await completed(second.body.run.id)).conversationId, b.conversationId);
    const recorded = openControlPlane(database);
    try {
      const db = recorded.database, repo = new BotRepository(db), definition = repo.owned("bot-fixture", botId, user.userId)!;
      const version = db.sql.prepare(`SELECT manifest FROM bot_versions v JOIN bot_runs r USING(bot_id,digest)
        WHERE r.id=?`).get(first.body.run.id);
      const activeDigest = repo.storeHostedConfiguration(definition, JSON.parse(String(version!.manifest)));
      repo.bindProduct(definition, `bot:${botId}`);
      repo.observeConfiguration(definition, { activeDigest, pendingDigest: null, state: "live" });
    } finally { recorded.database.close(); }
    const self = await api(runs, "POST", command("Author can still run their Bot"), cookie);
    assert.equal(self.response.status, 202, JSON.stringify(self.body));
    assert.equal((await completed(self.body.run.id)).text, "测试结果");
    return;
  }
  if (!process.env.PINORY_TEST_SUPERVISOR_IMAGE) return;
  const installation = join(project, ".pi", "extensions", "fixture-bot");
  mkdirSync(installation, { recursive: true });
  writeFileSync(join(installation, "template.bin"), Buffer.of(17, 18));
  writeFileSync(join(installation, "fixture.mjs"), `
    import * as fs from 'node:fs';
    export default pi => pi.registerTool({
      name: 'fixture_convert', label: 'Convert attachment', description: 'Convert a fixture attachment.',
      parameters: { type: 'object', properties: {} }, async execute() {
        if (fs.existsSync('/workspace/AGENTS.md') || fs.existsSync('/pinory/global-agent/platform.key')) throw new Error('unexpected access');
        const file = fs.readFileSync('/workspace/input/attachments/原图.bin');
        const template = fs.readFileSync(new URL('./template.bin', import.meta.url));
        const rules = fs.readFileSync('/workspace/source/folder-1/rules.json');
        fs.writeFileSync('/workspace/output/交付.bin', Buffer.concat([file, template, rules]));
        return { content: [{ type: 'text', text: 'Converted' }] };
      }
    });
  `);
  writeFileSync(join(installation, "plugin.json"), JSON.stringify({ id: "fixture-bot", version: "1.0.0", runtimeEntries: ["./fixture.mjs"] }));
  writeFileSync(join(project, ".pi", "settings.json"), JSON.stringify({ plugins: { entries: {
    "fixture-bot": { enabled: true },
    "pi-secrets-local": { enabled: true },
  } } }));
  assert.equal((await edit(["plugin:fixture-bot"])).response.status, 200);
  assert.equal((await api(profile, "PATCH", { outputRetentionDays: 2 }, cookie)).body.bot.outputRetentionDays, 2);
  const deliveryPolicy = await api(dataAccessPath, "PUT", authorPolicy, cookie);
  assert.equal(deliveryPolicy.response.status, 200, JSON.stringify(deliveryPolicy.body));
  assert.equal((await fetch(origin + `/api/bots/${botId}/references${projectQuery}`, { headers: { cookie } })).status, 404);
  const deliveryChat = randomUUID();
  const submitAttachment = async () => {
    const payload = new FormData();
    payload.set("command", JSON.stringify({ requestId: randomUUID(), conversationId: deliveryChat, text: "请处理附件" }));
    payload.append("attachment", new Blob([new Uint8Array([0, 255, 8])]), "原图.bin");
    const response = await fetch(origin + runs, { method: "POST", headers: { cookie }, body: payload });
    const value = await response.json() as { run: { id: string } };
    assert.equal(response.status, 202, JSON.stringify(value));
    return value;
  };
  const body = await submitAttachment();
  const delivered = await completed(body.run.id, 700);
  assert.equal(delivered.files[0].name, "交付.bin");
  assert.equal(delivered.outputsExpireAt - delivered.finishedAt, 2 * 86_400_000);
  assert.equal(existsSync(join(project, "Bot 输出")), false);
  const attachment = `/api/bots/${botId}/runs/${body.run.id}/files/0${projectQuery}`;
  assert.equal((await fetch(origin + attachment)).status, 401);
  const downloaded = await fetch(origin + attachment, { headers: { cookie } });
  assert.equal(downloaded.status, 200);
  const expected = Buffer.concat([Buffer.from([0, 255, 8, 17, 18]), Buffer.from('{"length":3}')]);
  assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), expected);
  const saved = await api(attachment, "POST", undefined, cookie);
  assert.equal(saved.response.status, 200, JSON.stringify(saved.body));
  const savedPath = join(project, saved.body.path);
  assert.deepEqual(readFileSync(savedPath), expected);
  assert.equal((await api(attachment, "POST", undefined, cookie)).body.path, saved.body.path);
  writeFileSync(savedPath, Buffer.alloc(expected.length));
  assert.equal((await api(attachment, "POST", undefined, cookie)).response.status, 400);
  assert.deepEqual(readFileSync(savedPath), Buffer.alloc(expected.length));
  writeFileSync(savedPath, expected);
  const plane = openControlPlane(database);
  try {
    await stop();
    assert.equal(plane.database.sql.prepare("UPDATE bot_runs SET outputs_expire_at=? WHERE id=?")
      .run(Date.now() - 60_000, body.run.id).changes, 1);
    await start();
    assert.equal((await fetch(origin + attachment, { headers: { cookie }, cache: "no-store" })).status, 404);
    assert.equal((await api(attachment, "POST", undefined, cookie)).response.status, 404);
    const file = plane.database.sql.prepare("SELECT 1 FROM bot_run_file_groups WHERE run_id=? AND direction='output'");
    assert.ok(file.get(body.run.id), "host startup does not reclaim expired files");
    const next = await submitAttachment();
    await completed(next.run.id, 700);
    for (let i = 0; file.get(body.run.id) && i < 50; i++) await delay(100);
    assert.equal(file.get(body.run.id), undefined);
    assert.ok(file.get(next.run.id), "background cleanup preserves the newly delivered file");
    const expired = await completed(body.run.id, 1);
    assert.equal(expired.files[0].name, "交付.bin");
    assert.ok(expired.outputsExpireAt < Date.now());
  } finally { plane.database.close(); }
  assert.deepEqual(readFileSync(savedPath), expected);
  assert.equal((await api(chatPath(deliveryChat), "DELETE", undefined, cookie)).response.status, 200);
  assert.deepEqual((await api(runs + "&conversationId=" + deliveryChat, "GET", undefined, cookie)).body.runs, []);
  assert.equal((await edit([botLocalVaultExtension])).response.status, 200);
  const vaultSelection = { ...initialPolicy, extensionData: [botLocalVaultExtension] };
  const vaultCatalog = await api(dataAccessPath, "GET", undefined, cookie);
  assert.ok(vaultCatalog.body.extensions.some((entry: { id: string; access: string }) =>
    entry.id === botLocalVaultExtension && entry.access === "core-vault"), JSON.stringify(vaultCatalog.body));
  assert.equal((await api(dataAccessPath, "PUT", { ...initialPolicy, credentialActions: true }, cookie)).response.status, 400);
  for (const allowed of [true, false]) {
    const policy = allowed ? vaultSelection : initialPolicy;
    assert.deepEqual((await api(dataAccessPath, "PUT", policy, cookie)).body, { policy });
    const firstPrompt = prompts.length;
    const queued = await api(runs, "POST", {
      requestId: randomUUID(), conversationId: randomUUID(), text: "credential-policy-fixture",
    }, cookie);
    await completed(queued.body.run.id);
    const attempts = prompts.slice(firstPrompt);
    assert.equal(attempts.length, allowed ? 2 : 1);
    assert.equal(JSON.stringify(attempts[0].tools).includes("run_credential_action"), allowed);
    assert.doesNotMatch(JSON.stringify(attempts), /prepare_credential_action/);
    if (allowed) assert.match(JSON.stringify(attempts[1].messages), /没有来源 Agent 的有效凭据授权/);
  }
  assert.equal((await api(`/api/bots/${botId}${projectQuery}`, "DELETE", undefined, cookie)).body.archived, false);
  assert.deepEqual(readFileSync(savedPath), expected);
  assert.doesNotMatch(JSON.stringify(prompts), /DO_NOT_COPY_PRIVATE_PROJECT_RULES/);
  const { resolveContainerEngineAsync } = await import("../core/security/sandbox/container-engine.ts");
  const { runContainerCommand } = await import("../core/security/sandbox/container-command.ts");
  const { projectContainerName } = await import("../core/security/sandbox/project-containers.ts");
  const { botContainerRoot } = await import("../core/security/sandbox/task-workspace.ts");
  const engine = await resolveContainerEngineAsync();
  assert.ok(engine);
  const container = projectContainerName(botContainerRoot(project, hostState));
  const exists = async () => (await runContainerCommand(engine, ["container", "inspect", "--format", "{{.Name}}", container], 10_000)).code === 0;
  assert.equal(await exists(), true, "the Bot pool is available for reuse while its source exists");
  const removed = await api("/api/project-delete", "POST", {
    projectId: "bot-fixture", permissionProjectId: "bot-fixture", mode: "keepData",
  }, cookie);
  assert.equal(removed.response.status, 200, JSON.stringify(removed.body));
  assert.equal(await exists(), false, "removing the source also retires its Bot pool");
  assert.deepEqual(readFileSync(savedPath), expected, "keeping project data preserves already saved deliveries");
}

const skip = !process.env.PINORY_TEST_SUPERVISOR_IMAGE && "Requires a test runner image";
test("local Pinory blocks Bot creation and preserves existing private Bots across restarts",
  { timeout: 240_000, skip }, t => verifyPrivateBot(t, false));
test("managed private Bots keep project authorization and follow the host concurrency policy",
  { timeout: 180_000, skip }, t => verifyPrivateBot(t, true));
