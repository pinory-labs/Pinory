import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

export async function stopVerificationServer(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  if (process.platform === "win32") {
    await once(spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true, stdio: "ignore" }), "exit");
  } else child.kill("SIGTERM");
  await exited;
}

/** Run the built production server against a caller-supplied, disposable PINORY_HOME. */
export async function startVerificationServer(env, host="127.0.0.1") {
  const socket = createServer(); socket.listen(0, host); await once(socket, "listening");
  const { port } = socket.address(); await new Promise(resolve => socket.close(resolve));
  const origin = `http://${host}:${port}`;
  const child = spawn(process.execPath, ["build/server/server.js"], { windowsHide: true, stdio: "ignore",
    env: { ...env, PINORY_PORT: String(port), PINORY_HOST: host, PI_OFFLINE: "1" } });
  const close = () => stopVerificationServer(child);
  try {
    for (let i = 0; i < 100; i++) {
      if (await fetch(origin + "/api/auth/status").then(r => r.ok, () => false)) return { origin, close };
      if (child.exitCode !== null) throw Error(`Test server exited: ${child.exitCode}`);
      await delay(200);
    }
    throw Error("Timed out starting the isolated Pinory server");
  } catch (error) { await close(); throw error; }
}
