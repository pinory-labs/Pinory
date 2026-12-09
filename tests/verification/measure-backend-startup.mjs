import { join } from "node:path";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { isolatedEnvironment, verificationTemp } from "./context.mjs";
import { ownerClient, provisionProjects } from "./control-plane.mjs";
import { startVerificationServer } from "./local-server.mjs";

const root = await mkdtemp(join(verificationTemp(), "backend-startup-"));
let server;
try {
  const env = isolatedEnvironment(root), project = join(root, "project");
  await mkdir(project);
  await provisionProjects(env.PINORY_HOME, [{
    id: "backend-startup",
    path: project,
    name: "Backend startup",
    summary: "",
    executionMode: "host-unrestricted"
  }]);
  const sessionCount = Number.parseInt(process.env.PINORY_BENCH_SESSIONS ?? "0", 10);
  if (sessionCount > 0) {
    const { openControlPlane } = await import(pathToFileURL(join(process.cwd(), "build/server/control-plane.js")).href);
    const plane = openControlPlane(join(env.PINORY_HOME, ".pi", "pinory", "control.sqlite"));
    try {
      const record = plane.projects.find("backend-startup");
      const sessions = join(project, ".pi", "agents", record.assistantId, "sessions");
      await mkdir(sessions, { recursive: true });
      for (let i = 0; i < sessionCount; i++) {
        const id = `session-${String(i).padStart(5, "0")}`;
        await writeFile(join(sessions, `${id}.jsonl`), [
          JSON.stringify({ type: "session", id, cwd: project }),
          JSON.stringify({ type: "message", message: { role: "user", content: [{ type: "text", text: `message ${i}` }] } })
        ].join("\n") + "\n");
      }
    } finally {
      plane.database.close();
    }
  }
  server = await startVerificationServer(env);
  const api = await ownerClient(server.origin);
  const samples = [];
  for (let i = 0; i < 5; i++) {
    const started = performance.now();
    const response = await api(server.origin + "/api/bootstrap?projectId=backend-startup");
    const elapsedMs = Math.round(performance.now() - started);
    if (!response.ok) throw new Error(`bootstrap failed: ${response.status} ${await response.text()}`);
    samples.push(elapsedMs);
    console.log(JSON.stringify({ sample: i + 1, elapsedMs }));
  }
  console.log(JSON.stringify({
    summary: {
      minMs: Math.min(...samples),
      medianMs: [...samples].sort((a, b) => a - b)[Math.floor(samples.length / 2)],
      maxMs: Math.max(...samples)
    }
  }));
} finally {
  await server?.close();
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
