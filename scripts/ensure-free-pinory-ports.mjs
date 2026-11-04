import { spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

function apiPort(env) {
  const raw = env.PINORY_PORT ?? "30143";
  if (!/^\d+$/.test(raw)) return 30143;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 1 && value <= 65535 ? value : 30143;
}

function canListen(port) {
  return new Promise((resolveResult, reject) => {
    const server = createServer();
    server.once("error", error => error.code === "EADDRINUSE" ? resolveResult(false) : reject(error));
    server.listen(port, "0.0.0.0", () => server.close(error => error ? reject(error) : resolveResult(true)));
  });
}

export async function findBusyPinoryPorts(env = process.env, listen = canListen) {
  const ports = [...new Set([30142, apiPort(env)])];
  const busy = [];
  for (const port of ports) if (!await listen(port)) busy.push(port);
  return busy;
}

function runPowerShell(executable, root, env) {
  return spawnSync(executable, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
    resolve(root, "scripts", "stop-pinory.ps1"), "-RequireFreePorts"], {
    encoding: "utf8", env, windowsHide: true, timeout: 30000
  });
}

export async function ensureFreePinoryPorts(root, env = process.env, { listen = canListen, cleanup = runPowerShell } = {}) {
  const busy = await findBusyPinoryPorts(env, listen);
  if (!busy.length) return;

  let result = cleanup("pwsh.exe", root, env);
  if (result.error?.code === "ENOENT") result = cleanup("powershell.exe", root, env);
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error((result.stderr || result.stdout || "Pinory ports are still in use").trim());

  const remaining = await findBusyPinoryPorts(env, listen);
  if (remaining.length) throw new Error("Pinory ports remain in use after cleanup: " + remaining.join(", "));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await ensureFreePinoryPorts(process.argv[2] ?? resolve(".")); }
  catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; }
}
