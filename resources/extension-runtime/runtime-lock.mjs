import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** Shared by runtime installers and the trusted outer Supervisor. */
export async function withFilesystemLock(target, action, filesystem = { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync }, parent = dirname(target), skipBusy = false) {
  filesystem.mkdirSync(parent, { recursive: true });
  const lock = target + ".lock", deadline = Date.now() + 300000;
  const removeLock = () => filesystem.rmSync(lock, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  for (;;) {
    try { filesystem.mkdirSync(lock); break; }
    catch (error) {
      if (error.code !== "EEXIST") throw error;
      try {
        const owner = JSON.parse(filesystem.readFileSync(lock + "/owner.json", "utf8"));
        try { process.kill(owner.pid, 0); } catch (failure) { if (failure.code === "ESRCH") { removeLock(); continue; } }
      } catch {
        try { if (Date.now() - filesystem.statSync(lock).mtimeMs > 30000 && !filesystem.existsSync(lock + "/owner.json")) {
          removeLock(); continue;
        } } catch {}
      }
      if (skipBusy) return;
      if (Date.now() > deadline) throw new Error("Runtime preparation is busy: " + target);
      await new Promise(done => setTimeout(done, 200));
    }
  }
  try {
    filesystem.writeFileSync(lock + "/owner.json", JSON.stringify({ pid: process.pid }));
    return await action();
  } finally { removeLock(); }
}
