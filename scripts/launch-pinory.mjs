import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, openSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureRuntimeLayout, resolveRuntimeLayout, runtimeEnvironment } from "../resources/extension-runtime/runtime-environment.mjs";
import { resolveLanguageRuntime } from "../resources/extension-runtime/runtime-manager.mjs";
import { ensureFreePinoryPorts } from "./ensure-free-pinory-ports.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const layout = resolveRuntimeLayout(root);
const selectedNode = process.env.PINORY_NODE
  ? { executable: process.env.PINORY_NODE }
  : await resolveLanguageRuntime({ language: "node", layout, env: process.env });
const executableIdentity = executable => {
  const path = realpathSync(executable);
  return process.platform === "win32" ? path.toLowerCase() : path;
};
if (executableIdentity(selectedNode.executable) !== executableIdentity(process.execPath)) {
  const env = { ...process.env, PINORY_NODE: selectedNode.executable };
  delete env.PINORY_BOOTSTRAP_NODE;
  const result = spawnSync(selectedNode.executable, [fileURLToPath(import.meta.url), ...process.argv.slice(2)], {
    cwd: root, env, stdio: "inherit", windowsHide: true
  });
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
}
ensureRuntimeLayout(layout);
const processEnvironment = { ...process.env };
delete processEnvironment.PINORY_BOOTSTRAP_NODE;
const env = { ...runtimeEnvironment(layout, processEnvironment, { executable: selectedNode.executable }), PINORY_NODE: selectedNode.executable, PINORY_NODE_DIR: dirname(selectedNode.executable),
  PINORY_HOST: process.env.PINORY_HOST || "0.0.0.0", PINORY_PORT: process.env.PINORY_PORT || "30143", NEXT_TELEMETRY_DISABLED: "1" };
const development = process.argv.includes("--development");
if (development) {
  const child = spawn(process.env.ComSpec || "cmd.exe", ["/d", "/c", join(root, "scripts", "start-development.cmd")], { cwd: root, env, stdio: "inherit", windowsHide: true });
  child.on("error", error => { console.error(error.message); process.exitCode = 1; });
  child.on("exit", code => { process.exitCode = code ?? 1; });
} else {
  // A packaged host uses one production port. Leave other installations and
  // a source checkout's development server under their own lifecycle manager.
  try { if (!existsSync(join(root, "pinory-install.json"))) await ensureFreePinoryPorts(root, env); }
  catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exit(1); }
  const out = join(layout.logs, "server-current.out.log"), err = join(layout.logs, "server-current.err.log");
  const stdout = openSync(out, "w"), stderr = openSync(err, "w");
  let server;
  try {
    server = spawn(process.execPath, [join(root, "build", "server", "server.js")], { cwd: root, env, detached: true, windowsHide: true, stdio: ["ignore", stdout, stderr] });
    await new Promise((done, reject) => { server.once("spawn", done); server.once("error", reject); });
  } finally { closeSync(stdout); closeSync(stderr); }
  server.unref();
  const health = spawnSync(process.execPath, [join(root, "build", "server", "readiness-check.js"), `http://127.0.0.1:${env.PINORY_PORT}/api/auth/status`, "30000", out, err], { cwd: root, env, stdio: "inherit", windowsHide: true });
  if (health.status !== 0) {
    if (server.pid) spawnSync("taskkill.exe", ["/pid", String(server.pid), "/t", "/f"], { windowsHide: true, stdio: "ignore" });
    process.exit(1);
  }
  if (process.env.PINORY_OPEN_BROWSER !== "0") {
    const browser = spawn("explorer.exe", [`http://127.0.0.1:${env.PINORY_PORT}/`], { detached: true, stdio: "ignore", windowsHide: true });
    browser.on("error", error => console.error(`Open http://127.0.0.1:${env.PINORY_PORT}/ (${error.message})`));
    browser.unref();
  }
}
