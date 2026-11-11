import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { acquireDirectoryLock } from "./file-lock.mjs";
import { paths } from "./paths.mjs";
import { spawnWithinRunner } from "./runner-boundary.mjs";

/**
 * Find the Playwright-managed Chromium executable under the installation
 * runtime. This is deliberately separate from system Chrome discovery.
 */
export function discoverManagedChromium(root) {
  for (const directory of root ? [root] : paths.chromiumDirs) {
    if (!existsSync(directory)) continue;
    const found = findExecutable(directory);
    if (found) return found;
  }
  return null;
}

export async function installManagedChromium() {
  if (process.env.PINORY_RUNTIME_INSTALL_ALLOWED !== "1") throw new Error("Runtime installation requires the host-authorized installation process");
  const existing = discoverManagedChromium();
  if (existing) return { installed: true, path: existing, reused: true };

  const lock = acquireDirectoryLock(`${paths.chromiumDir}.install.lock`, {
    label: "managed Chromium installation",
    // A first install is a network operation. Give another browser request
    // enough time to reuse the same download instead of failing after the
    // short lock window used for ordinary profile operations.
    timeoutMs: 300000
  });
  try {
    const ready = discoverManagedChromium();
    if (ready) return { installed: true, path: ready, reused: true };

    mkdirSync(paths.chromiumDir, { recursive: true });
    const helperPath = resolve(paths.pluginRoot, "lib", "playwright-install.mjs");
    if (!existsSync(helperPath)) throw new Error("managed Chromium installer is unavailable");

    await runInstaller(helperPath);
    const executable = discoverManagedChromium(paths.chromiumDir);
    if (!executable) throw new Error(`Chromium download completed but no executable was found below ${paths.chromiumDir}`);
    writeFileSync(join(paths.chromiumDir, ".pinory-runtime.json"), JSON.stringify({ language: "playwright-chromium", version: playwrightVersion(),
      platform: process.platform, arch: process.arch, executable: relative(paths.chromiumDir, executable).split(/[\\/]/).join("/") }) + "\n");
    return { installed: true, path: executable, reused: false };
  } finally {
    lock.release();
  }
}

async function runInstaller(helperPath) {
  await new Promise((resolvePromise, reject) => {
    const child = spawnWithinRunner(process.execPath, [helperPath, "chromium"], {
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        PLAYWRIGHT_BROWSERS_PATH: paths.chromiumDir
      }
    });
    let output = "";
    const capture = (chunk) => { output = `${output}${String(chunk)}`.slice(-12000); };
    child.stdout?.on("data", capture);
    child.stderr?.on("data", capture);
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) return resolvePromise();
      const detail = output.trim();
      reject(new Error(`managed Chromium download failed${detail ? `: ${detail}` : ` (exit ${code ?? "unknown"}${signal ? `, ${signal}` : ""})`}`));
    });
  });
}

function findExecutable(root, depth = 0) {
  const names = executableNames();
  if (depth > 8) return null;
  for (const name of names) {
    const direct = join(root, name);
    if (existsSync(direct)) return direct;
  }
  let entries;
  try { entries = readdirSync(root, { withFileTypes: true }); } catch { return null; }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const found = findExecutable(join(root, entry.name), depth + 1);
    if (found) return found;
  }
  return null;
}

function executableNames() {
  if (process.platform === "win32") return ["chrome.exe"];
  if (process.platform === "darwin") return ["Chromium", "chrome"];
  return ["chrome"];
}
