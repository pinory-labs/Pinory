import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ownerClient } from "../../tests/fixtures/owner-client.ts";

test("HTTP functional-model save preserves capabilities, removes preferences and validates metadata", { timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-capability-http-"));
  mkdirSync(join(root, ".pi"));
  const modelsPath = join(root, ".pi", "models.json");
  const old = JSON.stringify({ providers: { fixture: { apiKey: "fixture-key", headers: { "x-keep": "yes" }, models: [] } },
    other: { keep: true }, pinory: { capabilityModels: { videoGeneration: { defaultModel: "fixture/agnes-video-2.5-flash", models: [{
      id: "agnes-video-2.5-flash", provider: "fixture", api: "agnes-video-async", capabilities: { maxInputImages: 5 }
    }] } } } });
  writeFileSync(modelsPath, old);
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = (socket.address() as { port: number }).port;
  await new Promise<void>(resolve => socket.close(() => resolve()));
  const child = spawn(process.execPath, ["--experimental-strip-types", fileURLToPath(new URL("./server.ts", import.meta.url))], {
    env: { ...process.env, PINORY_HOME: root, PINORY_PORT: String(port), PINORY_HOST: "127.0.0.1", PINORY_SECRET_BROKER_URL: `http://127.0.0.1:${port}` },
    stdio: ["ignore", "pipe", "pipe"]
  });
  const ready = new Promise<void>((resolveReady, reject) => {
    let output = "";
    const timer = setTimeout(() => reject(new Error("Isolated server startup timed out")), 15_000);
    const exited = () => { clearTimeout(timer); reject(new Error("Isolated server exited before listening")); };
    child.once("exit", exited);
    child.once("error", error => { clearTimeout(timer); reject(error); });
    child.stdout!.on("data", chunk => {
      output += String(chunk);
      if (output.includes("server listening")) { clearTimeout(timer); child.off("exit", exited); resolveReady(); }
    });
    child.stderr!.resume();
  });
  try {
    await ready;
    const origin = `http://127.0.0.1:${port}`;
    const fetch = await ownerClient(origin);
    const before = await (await fetch(`${origin}/api/models-config`)).json();
    const groups = before.capabilityModels;
    const model = groups.videoGeneration.models[0];
    assert.equal(model.defaultVideoSize, undefined);
    assert.equal(model.capabilities.maxInputImages, 5);
    model.timeoutMs = 90_000;
    model.capabilities.parameters = { durationSeconds: { minimum: 4, maximum: 8 } };
    model.transport = { referenceImageFormat: "url" };
    model.limits = { maxInputBytes: 8_000_000 };
    model.defaults = { durationSeconds: 6, aspectRatio: "16:9" };
    groups.textToSpeech.models = [{ ...model, id: "speech", api: "openai-audio-speech", input: ["text"], output: ["audio"],
      capabilities: undefined, transport: undefined, limits: undefined, defaults: { voice: "custom-voice" } }];
    groups.textToSpeech.defaultModel = "fixture/speech";
    const post = () => fetch(`${origin}/api/models-config/capabilities`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ capabilityModels: groups })
    });
    assert.equal((await post()).status, 200);
    const after = await (await fetch(`${origin}/api/models-config`)).json();
    assert.deepEqual(after.capabilityModels.videoGeneration.models[0].capabilities, model.capabilities);
    assert.deepEqual(after.capabilityModels.videoGeneration.models[0].transport, model.transport);
    assert.deepEqual(after.capabilityModels.videoGeneration.models[0].limits, model.limits);
    assert.equal(after.capabilityModels.videoGeneration.models[0].timeoutMs, 90_000);
    assert.deepEqual(after.capabilityModels.videoGeneration.models[0].defaults, model.defaults);
    assert.equal(after.capabilityModels.textToSpeech.models[0].defaults.voice, "custom-voice");
    groups.textToSpeech.models[0].defaults = {};
    assert.equal((await post()).status, 200);
    const cleared = await (await fetch(`${origin}/api/models-config`)).json();
    assert.equal(cleared.capabilityModels.textToSpeech.models[0].defaults, undefined);
    const saved = readFileSync(modelsPath, "utf8");
    assert.deepEqual(JSON.parse(saved).providers, { fixture: { models: [] } });
    assert.deepEqual(JSON.parse(saved).other, { keep: true });
    const backups = readdirSync(dirname(modelsPath)).filter(name => name.includes("before-capability-v2"));
    assert.equal(backups.length, 0);
    const invalidDefault = await fetch(`${origin}/api/models-config/capabilities`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ capabilityModels: groups, defaultChatModel: { provider: "missing", modelId: "missing" } })
    });
    assert.equal(invalidDefault.status, 400);
    assert.equal(readFileSync(modelsPath, "utf8"), saved);
    assert.equal(readdirSync(dirname(modelsPath)).includes("settings.json"), false);
    model.defaults.voice = "alloy";
    assert.equal((await post()).status, 400);
    assert.equal(readFileSync(modelsPath, "utf8"), saved);
    delete model.defaults.voice;
    model.capabilities.parameters.durationSeconds = { minimum: 12, maximum: 4 };
    const invalid = await post();
    assert.equal(invalid.status, 400);
    assert.equal(readFileSync(modelsPath, "utf8"), saved);
  } finally {
    if (child.exitCode === null) { child.kill(); await once(child, "exit"); }
    assert.equal(dirname(root), resolve(tmpdir()));
    assert.ok(basename(root).startsWith("pi-capability-http-"));
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
