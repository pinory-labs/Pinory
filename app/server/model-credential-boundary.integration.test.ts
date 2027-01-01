import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { provisionProjects } from "../../tests/fixtures/control-plane.ts";
import { disabledBuiltinExtensions } from "../../tests/fixtures/extension-settings.ts";
import { ownerClient } from "../../tests/fixtures/owner-client.ts";

async function fixtureServer(handler?: RequestListener) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as { port: number }).port;
  return { port, url: `http://127.0.0.1:${port}`, close: () => new Promise<void>(resolve => server.close(() => resolve())) };
}

function launchHost(home: string, address: { port: number; url: string }) {
  const child = spawn(process.execPath, ["--experimental-strip-types", fileURLToPath(new URL("./server.ts", import.meta.url))], {
    env: { ...process.env, PINORY_HOME: home, PINORY_PORT: String(address.port), PINORY_HOST: "127.0.0.1",
      PINORY_SECRET_BROKER_URL: address.url, OPENAI_API_KEY: "fixture-ambient-key", PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1" },
    stdio: ["ignore", "pipe", "pipe"]
  });
  child.stderr!.resume();
  const ready = new Promise<void>((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => reject(new Error("Test host did not start")), 15_000);
    child.once("exit", () => { clearTimeout(timer); reject(new Error("Test host exited")); });
    const onData = (chunk: Buffer) => {
      output += String(chunk);
      if (!output.includes("server listening")) return;
      clearTimeout(timer);
      child.stdout!.off("data", onData);
      child.stdout!.resume();
      resolve();
    };
    child.stdout!.on("data", onData);
  });
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) { child.kill(); await once(child, "exit"); }
  };
  return { ready, stop };
}

test("model settings and saved probes keep each credential at its own endpoint", { timeout: 30_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), "pinory-credential-http-"));
  const project = join(home, "default", ".pi");
  const aKey = "fixture-provider-a-secret";
  const bKey = "fixture-provider-b-secret";
  const replacement = "fixture-provider-a-replacement";
  const googleKey = "fixture-google-secret";
  const aRequests: string[] = [], bRequests: string[] = [];
  const fakeResult = { data: [{ id: "chat" }] };
  let redirect = false;
  const b = await fixtureServer((request, response) => {
    request.resume();
    bRequests.push(request.headers.authorization ?? "");
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(fakeResult));
  });
  const a = await fixtureServer((request, response) => {
    request.resume();
    const key = request.headers.authorization ?? String(request.headers["x-goog-api-key"] ?? "");
    aRequests.push(key);
    if (redirect) {
      response.writeHead(307, { location: b.url + "/v1/other" });
      response.end();
    } else {
      response.setHeader("content-type", "application/json");
      if (request.url?.endsWith("/models")) response.end(JSON.stringify(fakeResult));
      else {
        response.statusCode = 400;
        response.end(JSON.stringify({ error: { message: "fake upstream echoed " + key } }));
      }
    }
  });
  const allocated = await fixtureServer();
  await allocated.close();
  const declarations = join(project, "models.json");
  const auth = join(project, "auth.json");
  mkdirSync(project, { recursive: true });
  const connection = (baseUrl: string, apiKey: string, api = "openai-completions") => ({
    baseUrl, api, apiKey, models: [{ id: "chat" }]
  });
  writeFileSync(declarations, JSON.stringify({ providers: {
    a: connection(a.url + "/v1", aKey), b: connection(b.url + "/v1", bKey),
    google: connection(a.url + "/v1", googleKey, "google-generative-ai"),
  } }));
  writeFileSync(auth, JSON.stringify({ anthropic: { type: "api_key", key: "fixture-old-pi-key" } }));
  const launch = () => launchHost(home, allocated);
  let host = launch();
  const secretText = /fixture-(?:provider-[ab]-(?:secret|replacement)|google-secret|old-pi-key|ambient-key)/;
  try {
    await host.ready;
    let fetch = await ownerClient(allocated.url);
    const read = async () => (await fetch(allocated.url + "/api/models-config")).json();
    const config = await read();
    assert.equal(config.providers.length, 3);
    assert.ok(config.providers.every((item: { credentialConfigured: boolean; apiKey: string }) => item.credentialConfigured && !item.apiKey));
    assert.doesNotMatch(JSON.stringify(config), secretText);
    assert.doesNotMatch(readFileSync(declarations, "utf8"), secretText);
    assert.equal(existsSync(auth), false);

    const post = async (path: string, body: object) => fetch(allocated.url + "/api/models-config/" + path, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body)
    });
    const testSaved = (provider: string) => post("test", { saved: true, provider, modelId: "chat" });
    const save = async (patch: object) => {
      const response = await post("provider", { ...config.providers.find((item: { name: string }) => item.name === "a"), ...patch });
      assert.equal(response.status, 200, await response.clone().text());
      const text = await response.text();
      assert.doesNotMatch(text, secretText);
      return JSON.parse(text).config.providers.find((item: { name: string }) => item.name === "a");
    };
    const error = await (await testSaved("a")).json();
    assert.match(error.message, /fake upstream echoed/);
    assert.doesNotMatch(error.message, secretText);
    const projects = await (await fetch(allocated.url + "/api/projects")).json();
    const projectId = projects.projects[0].id;
    const catalog = await post("fetch", { projectId, provider: "b", saved: true, baseUrl: b.url + "/v1", api: "openai-completions" });
    assert.deepEqual((await catalog.json()).models, ["chat"]);
    assert.deepEqual(aRequests, [`Bearer ${aKey}`]);
    assert.deepEqual(bRequests, [`Bearer ${bKey}`]);
    redirect = true;
    assert.equal((await (await testSaved("a")).json()).ok, false);
    assert.equal((await (await testSaved("google")).json()).ok, false);
    assert.deepEqual(aRequests, [`Bearer ${aKey}`, `Bearer ${aKey}`, googleKey]);
    assert.deepEqual(bRequests, [`Bearer ${bKey}`]);
    redirect = false;

    assert.equal((await save({ displayName: "Renamed label" })).credentialConfigured, true);
    assert.equal((await save({ apiKey: replacement })).credentialConfigured, true);
    await testSaved("a");
    assert.equal(aRequests.at(-1), `Bearer ${replacement}`);
    await host.stop();
    writeFileSync(auth, JSON.stringify({ anthropic: { type: "api_key", key: "fixture-restored-project-key" } }));
    host = launch();
    await host.ready;
    fetch = await ownerClient(allocated.url, globalThis.fetch, "login");
    assert.equal(existsSync(auth), false);
    await testSaved("a");
    assert.equal(aRequests.at(-1), `Bearer ${replacement}`);
    const routed = await save({ models: [{ ...config.providers[0].models[0], baseUrl: b.url + "/v1" }] });
    assert.equal(routed.credentialConfigured, true);
    assert.equal((await (await testSaved("a")).json()).ok, false);
    assert.deepEqual(bRequests, [`Bearer ${bKey}`]);
    const changed = await save({ baseUrl: b.url + "/v1" });
    assert.equal(changed.credentialConfigured, false);
    await save({ apiKey: aKey });
    assert.equal((await save({ clearApiKey: true })).credentialConfigured, false);
    await testSaved("a");
    assert.deepEqual(bRequests, [`Bearer ${bKey}`]);
  } finally {
    await host.stop();
    await Promise.all([a.close(), b.close()]);
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("an isolated project following global settings sends with the host key, including after rotation", { timeout: 60_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), "pinory-global-credential-http-"));
  const local = join(home, "local"), isolated = join(home, "isolated");
  const key = "fixture-global-first", rotated = "fixture-global-rotated";
  const requests: string[] = [];
  const upstream = await fixtureServer((request, response) => {
    request.on("end", () => {
      if (request.url !== "/v1/chat/completions") { response.writeHead(404).end(); return; }
      requests.push(request.headers.authorization ?? "");
      const envelope = { id: "fixture", object: "chat.completion.chunk", created: 1, model: "fixture-chat" };
      const event = (choices: object[]) => `data: ${JSON.stringify({ ...envelope, choices })}\n\n`;
      response.writeHead(200, { "content-type": "text/event-stream" }).end(
        event([{ index: 0, delta: { role: "assistant", content: "fixture reply" }, finish_reason: null }]) +
        event([{ index: 0, delta: {}, finish_reason: "stop" }]) + "data: [DONE]\n\n");
    });
    request.resume();
  });
  const allocated = await fixtureServer();
  await allocated.close();
  for (const dir of [home, local, isolated]) {
    mkdirSync(join(dir, ".pi"), { recursive: true });
    writeFileSync(join(dir, ".pi", "settings.json"), JSON.stringify(disabledBuiltinExtensions()));
  }
  provisionProjects(home, [
    { id: "local", name: "Local", path: local, summary: "", executionMode: "host-unrestricted" },
    { id: "isolated", name: "Isolated", path: isolated, summary: "", executionMode: "project-isolated" },
  ]);
  const providerDraft = { name: "fixture-global", baseUrl: upstream.url + "/v1", api: "openai-completions",
    apiKey: key, models: [{ id: "fixture-chat", input: ["text"], maxTokens: 2048, contextWindow: 16000 }] };
  const declarations = join(home, ".pi", "models.json");
  writeFileSync(declarations, JSON.stringify({ providers: { [providerDraft.name]: providerDraft } }));
  let host = launchHost(home, allocated);
  try {
    await host.ready;
    let fetch = await ownerClient(allocated.url);
    const post = async (path: string, body: object, status = 200) => {
      const response = await fetch(allocated.url + path, { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
      const text = await response.text();
      assert.doesNotMatch(text, /fixture-global-(?:first|rotated)/);
      assert.equal(response.status, status, text);
      return JSON.parse(text);
    };
    const provider = (config: { providers: { name: string; apiKey: string; credentialConfigured: boolean }[] }) =>
      config.providers.find(item => item.name === providerDraft.name);
    assert.doesNotMatch(readFileSync(declarations, "utf8"), /fixture-global-first/);
    const first = await fetch(allocated.url + "/api/models-config?projectId=local&scope=global&includeAuth=0");
    assert.equal(first.status, 200);
    assert.equal(provider(await first.json())?.credentialConfigured, true);
    const saved = await post("/api/models-config/typed-models", {
      projectId: "local", scope: "global", providerDraft, capabilityModels: {},
      defaultChatModel: { provider: "fixture-global", modelId: "fixture-chat" },
    });
    assert.equal(provider(saved.config)?.credentialConfigured, true);
    assert.equal(readFileSync(join(home, ".pi", "models.json"), "utf8").includes(key), false);
    await post("/api/models-config/selection", { projectId: "isolated", scope: "project", switchScope: true });
    const following = await post("/api/models-config/selection", {
      projectId: "isolated", scope: "global", expectedScope: "project", switchScope: true, clearProjectModels: true,
    });
    assert.equal(following.config.activeScope, "global");
    assert.equal(following.config.canEditGlobalModels, false);
    assert.equal(provider(following.config)?.credentialConfigured, true);
    assert.equal(provider(following.config)?.apiKey, "");
    assert.doesNotMatch(readFileSync(join(isolated, ".pi", "models.json"), "utf8"), /fixture-global-first/);
    await post("/api/models-config/provider", { projectId: "isolated", scope: "global", ...providerDraft }, 403);
    const expectRequest = async (value: string, count: number) => {
      for (let attempt = 0; requests.length < count && attempt < 200; attempt++) await delay(50);
      assert.equal(requests[count - 1], `Bearer ${value}`);
    };
    const newPrompt = { cwd: isolated, provider: "fixture-global", modelId: "fixture-chat", toolNames: [], type: "prompt", message: "hello" };
    const session = await post("/api/agent/new?projectId=isolated", newPrompt);
    await expectRequest(key, 1);
    const save = (apiKey: string) => post("/api/models-config/provider", { projectId: "local", scope: "global", ...providerDraft, apiKey });
    assert.equal(provider((await save("")).config)?.credentialConfigured, true);
    assert.equal(provider((await save(rotated)).config)?.credentialConfigured, true);
    await post(`/api/agent/${session.sessionId}?projectId=isolated`, { type: "prompt", message: "hello again" });
    await expectRequest(rotated, 2);
    await host.stop();
    host = launchHost(home, allocated);
    await host.ready;
    fetch = await ownerClient(allocated.url, globalThis.fetch, "login");
    await post("/api/agent/new?projectId=isolated", newPrompt);
    await expectRequest(rotated, 3);
  } finally {
    await host.stop();
    await upstream.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
