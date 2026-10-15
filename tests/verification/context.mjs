import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { ensureRuntimeLayout, resolveRuntimeLayout, runtimeEnvironment } from "../../resources/extension-runtime/runtime-environment.mjs";

const installation = resolve(import.meta.dirname, "../..");
let reportDirectory;
export function verificationTemp() {
  const layout = resolveRuntimeLayout(installation);
  const directory = join(layout.runtimeHome, "Temp");
  mkdirSync(directory, { recursive: true });
  return directory;
}
export function verificationReport(...parts) {
  if (!reportDirectory) {
    reportDirectory = mkdtempSync(join(verificationTemp(), "pinory-verification-"));
    const directory = reportDirectory;
    process.once("exit", () => {
      try { rmSync(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); }
      catch (error) { console.warn(`Could not remove verification temporary directory ${directory}: ${error.message}`); }
    });
  }
  return join(reportDirectory, ...parts);
}
export function isolatedEnvironment(directory, env = process.env) {
  const layout = resolveRuntimeLayout(installation, { ...env, PINORY_HOME: join(directory, "home"),
    PINORY_RUNTIME_HOME: join(directory, "runtime-home"), PINORY_CACHE_DIR: join(directory, "cache") });
  ensureRuntimeLayout(layout);
  return runtimeEnvironment(layout, env);
}
