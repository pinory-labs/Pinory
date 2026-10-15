import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { ensureRuntimeLayout, resolveRuntimeLayout, runtimeEnvironment } from "../../resources/extension-runtime/runtime-environment.mjs";

const installation = resolve(import.meta.dirname, "../..");
export function verificationTemp() {
  const layout = resolveRuntimeLayout(installation);
  const directory = join(layout.runtimeHome, "Temp");
  mkdirSync(directory, { recursive: true });
  return directory;
}
export function verificationReport(...parts) {
  const directory = resolveRuntimeLayout(installation).reports;
  mkdirSync(directory, { recursive: true });
  return join(directory, ...parts);
}
export function isolatedEnvironment(directory, env = process.env) {
  const layout = resolveRuntimeLayout(installation, { ...env, PINORY_HOME: join(directory, "home"),
    PINORY_RUNTIME_HOME: join(directory, "runtime-home"), PINORY_CACHE_DIR: join(directory, "cache") });
  ensureRuntimeLayout(layout);
  return runtimeEnvironment(layout, env);
}
