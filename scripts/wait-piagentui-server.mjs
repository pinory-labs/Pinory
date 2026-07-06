import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

const [healthUrl = "http://127.0.0.1:30143/api/health", timeoutMsArg = "30000", stdoutLog, stderrLog] = process.argv.slice(2);
const timeoutMs = Number.parseInt(timeoutMsArg, 10);
const deadline = Date.now() + (Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 30000);
let lastError = "";

while (Date.now() < deadline) {
  if (await isHealthy(healthUrl)) {
    process.exit(0);
  }
  await delay(500);
}

console.error(`PiAgentUI backend did not become healthy: ${healthUrl}`);
if (lastError) {
  console.error(`Last health check error: ${lastError}`);
}
printLogTail("server stdout", stdoutLog);
printLogTail("server stderr", stderrLog);
process.exit(1);

async function isHealthy(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1000);
  try {
    const response = await fetch(url, { signal: controller.signal });
    const body = await response.text().catch(() => "");
    if (response.ok) return true;
    lastError = `HTTP ${response.status}${body ? `: ${body.slice(0, 500)}` : ""}`;
    return false;
  } catch (error) {
    lastError = error instanceof Error ? error.message : String(error);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function printLogTail(label, filePath) {
  if (!filePath) return;
  let text = "";
  try {
    text = readFileSync(filePath, "utf8").trimEnd();
  } catch {
    return;
  }
  if (!text) return;
  const lines = text.split(/\r?\n/).slice(-80).join("\n");
  console.error(`--- ${label}: ${filePath} ---`);
  console.error(lines);
}
