import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID, X509Certificate } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:https";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { defaultAgentPreferences } from "../../shared/agents.ts";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { extensionDataPath } from "../../../resources/extension-runtime/extension-data.ts";
import { resolveBotLoadout } from "../../core/bots/capabilities.ts";
import { executeBotAgent } from "../../core/bots/agent-execution.ts";
import { IsolatedBotWorkspace } from "../../core/bots/workspace.ts";
import { openBotTask } from "../../core/bots/task-launch.ts";
import { resourcesDir, runtimeDir } from "../../core/paths.ts";
import { writeProjectRuntimeSettings } from "../../core/project-settings.ts";
import { configureSecretBroker, SecretBroker } from "../../core/secret-broker.ts";
import { resolveContainerEngineAsync } from "../../core/security/sandbox/container-engine.ts";
import { projectContainers } from "../../core/security/sandbox/project-containers.ts";
import { botContainerRoot, botWorkspaceRoot } from "../../core/security/sandbox/task-workspace.ts";
import { clearSecurityRuntime, getSecurityRuntime } from "../../core/security/runtime.ts";
import { setSourcePermission } from "../../core/security/permission-settings.ts";
import { projectSecretAuthorization } from "../../core/security/secret-authorization.ts";
import { protectedBrowserWorkflow } from "./credential-browser.ts";
import { CredentialBrowserRelay } from "./credential-browser-relay.ts";
import { authorizeBrowser, resolveBrowserWorkflowSource } from "./service.ts";

test("Bot can replay a source Agent's authorized login with real Chromium without handing the caller a secret or session", {
  skip: !process.env.PINORY_TEST_SUPERVISOR_IMAGE && "Requires the real container runner and Chromium",
  timeout: 110_000,
}, async () => {
  const root = await mkdtemp(join(tmpdir(), "pinory-credential-browser-"));
  const engine = await resolveContainerEngineAsync();
  assert.ok(engine);
  const origin = "https://fixture.example.test";
  const pw = `test-password-${randomUUID()}`;
  const args = ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes",
    "-subj", "/CN=fixture.example.test", "-addext", "subjectAltName=DNS:fixture.example.test", "-days", "1",
    "-keyout", "fixture.key", "-out", "fixture.crt"];
  if (process.platform === "win32") execFileSync("wsl.exe", ["-d", "Ubuntu", "--", "openssl", ...args], { cwd: root });
  else execFileSync("openssl", args, { cwd: root });
  const [key, cert] = await Promise.all([readFile(join(root, "fixture.key")), readFile(join(root, "fixture.crt"))]);
  const spki = createHash("sha256").update(new X509Certificate(cert).publicKey.export({ format: "der", type: "spki" })).digest("base64");
  let logins = 0;
  const server = createServer({ key, cert }, async (req, res) => {
    res.setHeader("content-type", "text/html; charset=utf-8");
    if (req.method === "POST" && req.url === "/login") {
      let body = "";
      for await (const chunk of req) body += chunk;
      if (new URLSearchParams(body).get("password") !== pw || req.headers.cookie) { res.writeHead(403); res.end("Incorrect credential"); return; }
      logins++;
      // The login page returns test account data; it must not be forwarded.
      res.setHeader("set-cookie", "test-session=AUTHENTICATED_TEST_COOKIE; HttpOnly; Secure; SameSite=Strict");
      res.end("<h1 id=done>Signed in</h1><p id=private>PRIVATE_SITE_DATA</p>");
      return;
    }
    res.end(`<form action="/login" method=post><input name=password type=password id=password required>
      <button id=submit type=submit>Sign in</button></form>`);
  });
  const processRuntime = process.env.PINORY_RUNTIME_DIR;
  process.env.PINORY_RUNTIME_DIR ??= runtimeDir;
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as { port: number };
    const sealed = new Map<string, string>();
    let locked = false;
    const broker = new SecretBroker(async () => { if (locked) throw new Error("Vault locked"); return pw; },
      undefined, undefined, projectSecretAuthorization, {
        async ensure() { throw new Error("Bot must never ask the author to unlock"); }, cancel() {},
      }, {
        async save(_project, id) { sealed.set(id, pw); },
        async load(_project, id) { return sealed.get(id); },
        async remove(id) { sealed.delete(id); },
      });
    configureSecretBroker(broker);
    writeProjectRuntimeSettings(root, { approvalMode: "manual" });
    const app = { kind: "app" as const, id: "pinory-browser" };
    setSourcePermission(root, app, "browser", "allow");
    const skill = "browser-workflow-test-login", skillDir = join(root, ".pi", "skills", skill);
    await mkdir(join(skillDir, "references"), { recursive: true });
    await writeFile(join(skillDir, "SKILL.md"), `---\nname: ${skill}\ndescription: Test login\n---\nFixture skill.\n`);
    const def = { version: 1, name: "fixture-login", parameters: { password: { type: "string", required: true, sensitive: true } },
      steps: [
        { id: "open", type: "open", url: origin },
        { id: "fill", type: "type", selector: "#password", value: { $param: "password" }, sensitive: true },
        { id: "go", type: "click", selector: "#submit" },
        { id: "confirm", type: "waitForSelector", locator: "#done" },
        { id: "private", type: "extractText", locator: "#private", saveAs: "private" },
      ], outputs: { private: { $var: "private" } } };
    await writeFile(join(skillDir, "references", "workflow.json"), JSON.stringify(def));
    const { validateAndHashWorkflow } = await import(pathToFileURL(join(resourcesDir, "apps", "pinory-browser", "lib", "workflow-schema.mjs")).href);
    const parsed = validateAndHashWorkflow(def);
    assert.ok(parsed.valid, JSON.stringify(parsed.errors));
    const workflowArgs = { session: "author-original", skill, skillScope: "project",
      workflowHash: parsed.workflowHash, parameters: { password: { secretRef: { source: "provider" as const, provider: "local", id: "fixture-ref" } } } };
    const source = { projectId: "fixture", projectPath: root, agentId: "agent-one" };
    const browserData = extensionDataPath(root, app.id, app.kind);
    await mkdir(join(browserData, "profiles"), { recursive: true });
    await mkdir(join(browserData, "workflows"), { recursive: true });
    await writeFile(join(browserData, "profiles", "author-cookies"), "AUTHOR_EXISTING_PROFILE");
    await writeFile(join(browserData, "workflows", "author-workflow.json"), JSON.stringify({ name: "shared-test-workflow" }));
    const assets = await resolveBotLoadout(root, { ...defaultAgentPreferences("Fixture", ""), id: source.agentId, instructions: "",
      projectId: source.projectId, isDefault: true, extensions: { mode: "select", extensionIds: ["app:pinory-browser", `skill:${skill}`] } },
    { directories: [], extensionData: ["app:pinory-browser"] });
    assert.deepEqual(assets.sourceMounts.filter(row => row.target.startsWith("/workspace/extension-data/")).map(row => row.source),
      [join(browserData, "workflows")]);
    const resolved = await resolveBrowserWorkflowSource(root, "workflow_replay", workflowArgs);
    const authorization = await authorizeBrowser(root, "workflow_replay", { ...workflowArgs, url: origin },
      { extensionId: app.id, extensionKind: app.kind }, undefined, resolved);
    const chain = authorization.request.principal.chain;
    const runtimeId = "author-original";
    const token = broker.registerRuntime({ ...source, runtimeId, pluginId: app.id, chain, permissions: [{ provider: "local", actions: ["browser_type"] }] });
    const request = broker.createPending(token, { projectId: source.projectId, runtimeId, pluginId: app.id, action: "browser_type",
      origin, nonce: "source_agent_test_approval_nonce", secretRef: workflowArgs.parameters.password.secretRef });
    await broker.confirmAutomatic(source.projectId, request.id);
    broker.revokeRuntime(runtimeId);
    locked = true;
    let starts = 0, enabled = false, verified = 0;
    const buildPorts: NonNullable<Parameters<typeof protectedBrowserWorkflow>[4]> = {
      relay: (target, signal) => new CredentialBrowserRelay(target, signal, {
        async resolve(host) { assert.equal(host, "fixture.example.test"); return [{ address: "93.184.216.34", family: 4 }]; },
        connect(destination) { assert.equal(destination.host, "93.184.216.34"); return connect(port, "127.0.0.1"); },
      }),
      open: async options => {
        starts++;
        const worker = await readFile(options.entry, "utf8");
        // Trust only this fixture's temporary public key. The shipped worker uses stock Chromium validation.
        const patch = `import { registerHooks as hooks } from "node:module";
hooks({ load(url,ctx,next) {
  const loaded = next(url,ctx);
  if (!url.endsWith("/browser-manager.mjs")) return loaded;
  const src = Buffer.from(loaded.source).toString();
  return { ...loaded, source: src.replace('args.unshift("--proxy-bypass-list=<-loopback>")',
    ${JSON.stringify(`args.unshift("--proxy-bypass-list=<-loopback>", "--ignore-certificate-errors-spki-list=${spki}")`)}) };
} });\n`;
        const entry = join(root, "fixture-worker.mjs");
        await writeFile(entry, patch + worker);
        return openBotTask({ ...options, entry });
      },
    };
    const build = (agentId: string, verify = async () => { verified++; }) =>
      protectedBrowserWorkflow(assets, { ...source, agentId }, () => { if (!enabled) throw new Error("Not opted in"); }, verify, buildPorts)!;
    const run = build(source.agentId), signal = AbortSignal.timeout(95_000);
    assert.equal((await run(workflowArgs, signal)).isError, true);
    enabled = true;
    assert.equal((await build("agent-two")(workflowArgs, signal)).isError, true);
    assert.equal((await build(source.agentId, async () => { throw new Error("Hosted caller revoked"); })(workflowArgs, signal)).isError, true);
    assert.equal((await run({ ...workflowArgs, workflowHash: "b".repeat(64) }, signal)).isError, true);
    await assert.rejects(broker.inheritedBrowserField(source, chain, workflowArgs.parameters.password.secretRef, "secret",
      "https://changed.example.test", () => {}, signal));
    const localRelay = new CredentialBrowserRelay(new URL("https://127.0.0.1"), signal);
    try { await assert.rejects(localRelay.call("tls.open", randomUUID(), signal), /not public/); }
    finally { localRelay.close(); }
    assert.equal(starts, 0);
    const model = fauxProvider().getModel();
    const names = ["workflow_list", "workflow_replay", "browser_environment"]
      .map(name => `mcp__app__pinory_browser__browser__${name}`);
    let step = 0;
    const result = await executeBotAgent({ name: "Fixture", description: "", instructions: "",
      model: { provider: model.provider, id: model.id, connectionHash: "test" } }, { text: "Run the approved login" }, signal, {
      model, inputBudget: Infinity, assertSource() {},
      workspace: () => IsolatedBotWorkspace.open({ assets, signal, assertSource() {}, attachments: [], references: [], credentialWorkflow: run }),
      complete: async context => {
        const last = context.messages.at(-1);
        if (last?.role === "toolResult") assert.equal(last.isError, false, JSON.stringify(last));
        if (step === 2) assert.match(JSON.stringify(last), /shared-test-workflow/);
        if (step === 3) assert.match(JSON.stringify(last), /已执行来源 Agent 批准的浏览器工作流/);
        if (step === 4) {
          assert.doesNotMatch(JSON.stringify(context.messages), /PRIVATE_SITE_DATA|AUTHENTICATED_TEST_COOKIE|test-password|runId|AUTHOR_EXISTING_PROFILE/);
          assert.doesNotMatch(JSON.stringify(last), /credential-workflow/);
          return fauxAssistantMessage("Login completed");
        }
        const calls = [["tool_search", { query: "workflow_list workflow_replay browser_environment", limit: 24 }],
          [names[0], {}], [names[1], workflowArgs], [names[2], {}]] as const;
        const [name, args] = calls[step++]!;
        return fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
      },
    });
    assert.equal(result.text, "Login completed");
    assert.equal(logins, 1);
    const grant = getSecurityRuntime(root).broker.listGrants().find(row => row.automaticSecretAgentId === source.agentId);
    assert.ok(grant);
    getSecurityRuntime(root).broker.revokeGrant(grant.id);
    assert.equal((await run(workflowArgs, signal)).isError, true);
    assert.equal(starts, 1);
    assert.equal(verified, 5);
    assert.deepEqual(broker.listPending(source.projectId), []);
  } finally {
    server.closeAllConnections();
    server.close();
    clearSecurityRuntime(root);
    if (processRuntime === undefined) delete process.env.PINORY_RUNTIME_DIR;
    else process.env.PINORY_RUNTIME_DIR = processRuntime;
    await projectContainers.removeProject(botContainerRoot(botWorkspaceRoot), engine);
    await projectContainers.removeProject(botContainerRoot(root), engine);
    await rm(root, { recursive: true, force: true });
  }
});
