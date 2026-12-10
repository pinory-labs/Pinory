import { existsSync } from "node:fs";
import { join } from "node:path";
import { listRuntimeInstallations } from "../../../extension-runtime/runtime-environment.mjs";
import { spawnWithinRunner } from "./runner-boundary.mjs";

export function inspectObscura(roots) {
  for (const root of roots) {
    const [installation] = listRuntimeInstallations(root, "browsers/obscura");
    if (installation) return { available: true, path: installation.executable, version: installation.version };
  }
  return { available: false };
}

export async function obscuraLaunch({ executable, account, profileDir, port, proxyServer, env, signal }) {
  if (!Number.isInteger(account?.fingerprintSeed)) throw new Error("Obscura requires an account with a saved seed");
  const identity = "pinory";
  // Identity configuration and browser storage both belong to the locked Profile.
  // Do not inherit process-wide identity overrides from another Obscura instance.
  const childEnv = Object.fromEntries(Object.entries(env).filter(([key]) => !/^OBSCURA_/i.test(key)));
  childEnv.OBSCURA_IDENTITIES_DIR = join(profileDir, "obscura", "identities");
  const identityArgs = ["identity", "add", identity, "--force", ...(account.obscuraStealth === false ? [] : ["--stealth"]),
    "--fingerprint-seed", String(account.fingerprintSeed), "--storage-dir", join(profileDir, "obscura", "storage")];
  if (account.obscuraProfile === "rotate") childEnv.OBSCURA_ROTATE_PROFILE = "1";
  else if (account.obscuraProfile != null) identityArgs.push("--profile", String(account.obscuraProfile));
  if (account.timezone) identityArgs.push("--timezone", account.timezone);
  if (account.obscuraPlatform) identityArgs.push("--platform", account.obscuraPlatform);
  if (account.obscuraUserAgent) identityArgs.push(`--user-agent=${account.obscuraUserAgent}`);
  if (account.obscuraGeolocation) identityArgs.push(`--geolocation=${account.obscuraGeolocation.latitude},${account.obscuraGeolocation.longitude}`);
  await new Promise((resolve, reject) => {
    const child = spawnWithinRunner(executable, identityArgs, { env: childEnv, signal, timeout: 10000, stdio: ["ignore", "ignore", "pipe"] });
    let message = "";
    child.stderr.on("data", chunk => { message = (message + chunk).slice(-1500); });
    child.once("error", reject);
    child.once("close", code => code === 0 ? resolve() : reject(new Error(`Obscura identity setup failed: ${message.trim() || code}`)));
  });
  return { args: ["serve", "--host", "127.0.0.1", "--port", String(port), "--identity", identity,
    ...(process.platform === "linux" && existsSync("/usr/share/fonts") ? ["--font-dir", "/usr/share/fonts"] : []),
    ...(proxyServer ? ["--proxy", proxyServer] : [])], env: childEnv };
}
