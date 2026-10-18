import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { resolveLanguageRuntime } from "./runtime-manager.mjs";

const [command, ...args] = process.argv.slice(2);
try {
  if (!["python", "python3", "pip", "pip3"].includes(command)) throw new Error("Unknown runtime command");
  const runtime = resolve(import.meta.dirname, "..");
  const selected = await resolveLanguageRuntime({ language: "python", layout: { runtime }, env: process.env });
  const child = spawn(selected.executable, command.startsWith("pip") ? ["-m", "pip", ...args] : args, {
    stdio: "inherit", windowsHide: true,
    env: { ...process.env, PATH: dirname(selected.executable) + (process.platform === "win32" ? ";" : ":") + (process.env.PATH ?? ""),
      PYTHONNOUSERSITE: "1", PYTHONDONTWRITEBYTECODE: "1", PYTHONUNBUFFERED: "1" }
  });
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
  child.once("error", error => { console.error(error.message); process.exitCode = 1; });
  child.once("exit", (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0); });
} catch (error) {
  console.error(`Pinory Python: ${error.message}`);
  process.exitCode = 1;
}
