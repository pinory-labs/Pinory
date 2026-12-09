import { join } from "node:path";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { isolatedEnvironment, verificationTemp } from "./context.mjs";
import { ownerClient, provisionProjects } from "./control-plane.mjs";
import { startVerificationServer } from "./local-server.mjs";

const root = await mkdtemp(join(verificationTemp(), "backend-endpoints-"));
let server;
try {
  const env = isolatedEnvironment(root), project = join(root, "project");
  await mkdir(project);
  await provisionProjects(env.PINORY_HOME, [{
    id: "backend-endpoints",
    path: project,
    name: "Backend endpoints",
    summary: "",
    executionMode: "host-unrestricted"
  }]);
  if (process.env.PINORY_BENCH_CONFIGURED_MODEL === "1") {
    const piHome = join(env.PINORY_HOME, ".pi");
    await mkdir(piHome, { recursive: true });
    await writeFile(join(piHome, "models.json"), JSON.stringify({
      providers: {
        fixture: {
          baseUrl: "https://models.example/v1",
          api: "openai-completions",
          apiKey: "test-key",
          models: [{ id: "fixture-chat", name: "Fixture Chat", input: ["text"] }]
        }
      }
    }));
  }
  server = await startVerificationServer(env);
  const api = await ownerClient(server.origin);
  const warmupMs = Number.parseInt(process.env.PINORY_BENCH_WARMUP_MS ?? "0", 10);
  if (warmupMs > 0) await new Promise(resolve => setTimeout(resolve, warmupMs));
  const endpoints = [
    { path: "/api/bootstrap?projectId=backend-endpoints" },
    { path: "/api/apps/activity", method: "POST", body: { action: "list" } },
    { path: "/api/apps/catalog?projectId=backend-endpoints" },
    { path: "/api/security/approvals?projectId=backend-endpoints" },
    { path: "/api/resources?projectId=backend-endpoints" },
    { path: "/api/config-summary?projectId=backend-endpoints" },
    { path: "/api/prompt-files?projectId=backend-endpoints" },
    { path: "/api/models?projectId=backend-endpoints" },
    { path: "/api/models-config?projectId=backend-endpoints&includeAuth=0" },
    { path: "/api/models-config?projectId=backend-endpoints&includeAuth=1" },
    { path: "/api/interactions/pending?projectId=backend-endpoints" },
    { path: "/api/bots?projectId=backend-endpoints" }
  ];
  const send = async endpoint => {
    const init = endpoint.method === "POST"
      ? { method: endpoint.method, headers: { "content-type": "application/json" }, body: JSON.stringify(endpoint.body) }
      : undefined;
    return api(server.origin + endpoint.path, init);
  };
  const coldStarted = performance.now();
  const coldConcurrent = await Promise.all(endpoints.map(async endpoint => {
    const requestStarted = performance.now();
    const response = await send(endpoint);
    await response.arrayBuffer();
    return { path: endpoint.path, status: response.status, elapsedMs: Math.round(performance.now() - requestStarted) };
  }));
  console.log(JSON.stringify({ coldConcurrentElapsedMs: Math.round(performance.now() - coldStarted), coldConcurrent }));
  for (const endpoint of endpoints) {
    for (let sample = 0; sample < 3; sample++) {
      const started = performance.now();
      const response = await send(endpoint);
      await response.arrayBuffer();
      console.log(JSON.stringify({ path: endpoint.path, sample: sample + 1, status: response.status, elapsedMs: Math.round(performance.now() - started) }));
    }
  }
  const started = performance.now();
  const concurrent = await Promise.all(endpoints.map(async endpoint => {
    const requestStarted = performance.now();
    const response = await send(endpoint);
    await response.arrayBuffer();
    return { path: endpoint.path, status: response.status, elapsedMs: Math.round(performance.now() - requestStarted) };
  }));
  console.log(JSON.stringify({ concurrentElapsedMs: Math.round(performance.now() - started), concurrent }));
} finally {
  await server?.close();
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
