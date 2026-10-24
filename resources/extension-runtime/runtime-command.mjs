import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { resolveLanguageRuntime } from "./runtime-manager.mjs";

const [command, ...args] = process.argv.slice(2);
try {
  const language = command === "pinory-runtime" ? args.shift() : ["python", "python3", "pip", "pip3"].includes(command) ? "python" : ["cargo", "rustc", "rustdoc"].includes(command) ? "rust" : command;
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(language ?? "")) throw new Error("Expected a runtime language identifier");
  const runtime = resolve(import.meta.dirname, "..");
  const catalog = resolve(runtime, "catalog", language + ".json");
  const declaration = existsSync(catalog) ? JSON.parse(readFileSync(catalog, "utf8")) : {};
  const selected = await resolveLanguageRuntime({ ...declaration, language, layout: { runtime }, env: process.env });
  const executable = selected.tools?.[command] ?? selected.executable;
  const child = spawn(executable, command.startsWith("pip") ? ["-m", "pip", ...args] : args, {
    stdio: "inherit", windowsHide: true,
    env: { ...process.env, ...selected.env, PATH: dirname(executable) + (process.platform === "win32" ? ";" : ":") + (selected.env?.PATH ?? process.env.PATH ?? ""),
      PYTHONNOUSERSITE: "1", PYTHONDONTWRITEBYTECODE: "1", PYTHONUNBUFFERED: "1" }
  });
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
  child.once("error", error => { console.error(error.message); process.exitCode = 1; });
  child.once("exit", (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0); });
} catch (error) {
  console.error(`Pinory runtime: ${error.message}`);
  process.exitCode = 1;
}
