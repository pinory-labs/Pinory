import { spawn } from "node:child_process";

/**
 * Browser MCP workers are already children of Pinory's ExecutionRunner.
 * Their descendants stay inside that Job Object/cgroup/process group. Keep
 * the spawn in one adapter so a worker cannot silently create an unmanaged
 * launcher when the host requires Runner ownership.
 */
export function spawnWithinRunner(command, args = [], options = {}) {
  if (process.env.PIAGENTUI_REQUIRE_RUNNER === "1" && process.env.PINORY_RUNNER_MANAGED !== "1") {
    throw new Error("browser child process requires a Pinory ExecutionRunner-owned MCP worker");
  }
  return spawn(command, args, {
    ...options,
    detached: options.detached ?? false,
    windowsHide: options.windowsHide ?? true
  });
}

export async function terminateWithinRunner(child, timeoutMs = 1500) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const pid = Number(child.pid);
  if (process.platform === "win32" && Number.isInteger(pid) && pid > 0) {
    await new Promise((resolve) => {
      const killer = spawnWithinRunner("taskkill.exe", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
      const timer = setTimeout(resolve, timeoutMs);
      killer.once("error", resolve);
      killer.once("close", () => { clearTimeout(timer); resolve(); });
    });
  } else if (Number.isInteger(pid) && pid > 0 && process.platform !== "win32") {
    try { process.kill(-pid, "SIGTERM"); } catch { try { child.kill("SIGTERM"); } catch {} }
    await waitForExit(child, timeoutMs);
    if (child.exitCode === null && child.signalCode === null) {
      try { process.kill(-pid, "SIGKILL"); } catch { try { child.kill("SIGKILL"); } catch {} }
    }
  } else {
    try { child.kill(); } catch {}
  }
}

function waitForExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, timeoutMs);
    child.once("exit", () => { clearTimeout(timer); resolve(); });
  });
}
