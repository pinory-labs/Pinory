import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("HTTP deletion accepts provider 123 and removes its models and overrides from disk", { timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "piagentui-provider-delete-http-"));
  mkdirSync(join(root, ".pi"));
  const modelsPath = join(root, ".pi", "models.json");
  const otherProvider = { baseUrl: "https://example.test/v1", api: "openai-completions", models: [{ id: "keep-model" }] };
  writeFileSync(modelsPath, JSON.stringify({ providers: {
    "123": { baseUrl: "https://example.test/v1", api: "openai-completions", models: [{ id: "remove-model" }], modelOverrides: { "remove-model": { maxTokens: 1234 } } },
    keep: otherProvider
  }, custom: { keep: true } }));
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = (socket.address() as { port: number }).port;
  await new Promise<void>((resolve) => socket.close(() => resolve()));
  const child = spawn(process.execPath, ["--experimental-strip-types", fileURLToPath(new URL("./server.ts", import.meta.url))], {
    env: { ...process.env, PIAGENTUI_HOME: root, PIAGENTUI_PORT: String(port), PIAGENTUI_HOST: "127.0.0.1", PIAGENTUI_SECRET_BROKER_URL: `http://127.0.0.1:${port}` },
    stdio: ["ignore", "pipe", "pipe"]
  });
  const ready = new Promise<void>((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => reject(new Error("Isolated test server startup timed out")), 15_000);
    const onExit = () => { clearTimeout(timer); reject(new Error("Isolated test server exited before listening")); };
    child.once("exit", onExit);
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
    child.stdout!.on("data", (chunk) => {
      output += String(chunk);
      if (output.includes("server listening")) {
        clearTimeout(timer);
        child.off("exit", onExit);
        resolve();
      }
    });
    child.stderr!.resume();
  });
  try {
    await ready;
    const base = `http://127.0.0.1:${port}`;
    const before = await (await fetch(base + "/api/models-config")).json();
    assert.equal(before.providers.some((provider: { name: string }) => provider.name === "123"), true);
    const response = await fetch(base + "/api/models-config/provider", {
      method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "123" })
    });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.deepEqual(result.config.providers.map((provider: { name: string }) => provider.name), ["keep"]);
    const saved = JSON.parse(readFileSync(modelsPath, "utf8"));
    assert.equal(Object.hasOwn(saved.providers, "123"), false);
    assert.deepEqual(saved.providers.keep, otherProvider);
    assert.deepEqual(saved.custom, { keep: true });
    const after = await (await fetch(base + "/api/models-config")).json();
    assert.deepEqual(after.providers.map((provider: { name: string }) => provider.name), ["keep"]);
  } finally {
    if (child.exitCode === null) { child.kill(); await once(child, "exit"); }
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
