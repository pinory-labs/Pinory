import { readFileSync } from "node:fs";
import { get as httpGet } from "node:http";
import { get as httpsGet } from "node:https";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isWebHostAllowed, readWebAccessSettings } from "../app/core/web-settings.ts";

const [healthUrl = "http://127.0.0.1:30143/api/health", timeoutMsArg = "30000", stdoutLog, stderrLog] = process.argv.slice(2);
const timeoutMs = Number.parseInt(timeoutMsArg, 10);
const deadline = Date.now() + (Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 30000);
const webAccess = readWebAccessSettings(resolve(process.env.PINORY_HOME ?? process.env.PIAGENTUI_HOME ?? "userdata", ".pi/settings.json"));
const hostCandidates = [new URL(healthUrl).hostname, ...webAccess.allowedHosts.flatMap(pattern =>
  pattern.startsWith(".") ? [pattern.slice(1), `pinory-readiness${pattern}`] : pattern === "*" ? ["localhost"] : [pattern]),
  "pinory-readiness.invalid"];
const healthHost = hostCandidates.find(candidate => isWebHostAllowed(candidate, webAccess));
if (!healthHost) {
  console.error("Pinory web access settings deny every configured health-check host.");
  process.exit(1);
}
let lastError = "";

while (Date.now() < deadline) {
  if (await isHealthy(healthUrl)) {
    process.exit(0);
  }
  await delay(500);
}

console.error(`Pinory backend did not become healthy: ${healthUrl}`);
if (lastError) {
  console.error(`Last health check error: ${lastError}`);
}
printLogTail("server stdout", stdoutLog);
printLogTail("server stderr", stderrLog);
process.exit(1);

async function isHealthy(url) {
  return new Promise(done => {
    const get = new URL(url).protocol === "https:" ? httpsGet : httpGet;
    const request = get(url, { headers: { host: healthHost } }, response => {
      let body = "";
      response.on("data", chunk => { if (body.length < 500) body += chunk.toString().slice(0, 500 - body.length); });
      response.on("end", () => {
        if (response.statusCode >= 200 && response.statusCode < 300) return done(true);
        lastError = `HTTP ${response.statusCode}${body ? `: ${body}` : ""}`;
        done(false);
      });
      response.on("error", error => { lastError = error.message; done(false); });
    });
    request.setTimeout(1000, () => request.destroy(new Error("Health check timed out")));
    request.on("error", error => { lastError = error.message; done(false); });
  });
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
